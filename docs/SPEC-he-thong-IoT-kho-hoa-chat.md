# SPEC – Hệ thống IoT giám sát đa điểm và điều khiển từ xa cho mô hình kho hóa chất

> Phiên bản 1.1 · 2026-12-08. Tài liệu đặc tả kỹ thuật để triển khai bằng Claude Code. Đây là nguồn sự thật duy nhất cho chân cắm, topic MQTT, định dạng JSON, logic điều khiển và API. Khi thay đổi một trong các phần này, phải cập nhật file này trước rồi mới sửa code.

**Thay đổi chính so với 1.0**

- Thêm topic `state` (retained): thiết bị báo trạng thái thật của quạt, còi, cổng; dashboard hiển thị theo `state`, không theo lệnh vừa gửi. Telemetry chỉ còn số đo.
- Còi là thiết bị dùng chung cấp node (`hazmat/sys/node01/...`) có bộ phân xử riêng; thêm lệnh `silence` (tắt tiếng còi nhưng quạt vẫn chạy) thay cho tắt còi khi đang báo động.
- Mọi yêu cầu kiểm tra cổng (nút, dashboard, Telegram) đều đi qua node01; node01 công bố kết quả cuối trên topic `gate`. Cảnh báo vi phạm chỉ phát một lần, từ server.
- Quạt có bảng quyết định theo thứ tự ưu tiên, ghi đè tay có hạn, quạt chạy thêm `purge_s` sau báo động, hỏng cảm biến gas thì bật quạt (fail-safe).
- Config có `cfg_ver`; node báo lại phiên bản đã áp dụng.
- Keepalive 5 s, ping camera 3 s → phát hiện offline ≤ 10 s. Bộ lọc gas 100 ms × 5 mẫu.
- Không thêm linh kiện: còi nối thẳng GPIO (tăng dòng ra của chân), có cách dự phòng nếu còi kêu nhỏ; relay được đặt mức tắt trước khi cấu hình chân.
- Node đệm cảnh báo khi mất mạng, chống lệnh trùng, có watchdog và bản tin `info`.
- Cửa + liên động: chỉ mở khóa khi có phản quang và kho an toàn (mục 6.7b). Mặc định không có servo: đèn xanh báo "cửa mở khóa"; servo là tùy chọn (`ENABLE_DOOR_SERVO`).
- Thêm HC-SR501 ở cổng: có người tới thì tự kiểm tra (mục 6.7a), bật/tắt từ dashboard và Telegram.
- Linh kiện theo danh sách thật: ESP32-CAM OV3660, còi TMB12A05, quạt XD4010S05M 5 V, mạch nguồn breadboard MB102; DHT11 cấp 3,3 V.
- Firmware dùng thư viện MQTT có QoS 1 (`256dpi/MQTT`) và tách mạng sang task riêng, để mạng chậm không làm trễ quạt/còi.
- Server bỏ qua topic do chính nó publish, xử lý `status` dạng chuỗi, phát hiện dữ liệu cũ, chống spam Telegram.
- Xác thực Mosquitto + ACL bắt buộc ở giai đoạn cuối. Yêu cầu phi chức năng có mã (NFR) và gắn với kịch bản kiểm thử.

## 1. Tổng quan

Đồ án môn học IoT, mô hình thu nhỏ gồm 2 khu chứa và một cổng ra vào (linh kiện đặt trên mặt phẳng, ghi nhãn từng khu). Hệ thống:

- **Giám sát nhiều điểm đo:** 2 khu (`khuA`, `khuB`), mỗi khu đo nhiệt độ, độ ẩm (DHT11) và khí gas/khói (MQ-2).
- **Tự xử lý tại chỗ:** gas vượt ngưỡng thì ESP32 tự bật quạt hút của khu đó và còi, kể cả khi mất mạng.
- **Điều khiển hai chiều:** dashboard/Telegram gửi lệnh (quạt, tắt tiếng còi, kiểm tra cổng) và cấu hình ngưỡng xuống từng khu; thiết bị trả ACK và báo trạng thái thật.
- **Kiểm tra cổng bằng camera:** người vào bấm nút → ESP32-CAM chụp → dịch vụ Python lọc HSV tìm dải phản quang → đèn xanh (cấp phép) hoặc đèn đỏ + còi (vi phạm).
- **Ứng dụng:** web dashboard realtime + bot Telegram.

Người dùng: nhân viên kho (theo dõi, nhận cảnh báo, điều khiển), quản trị (đổi ngưỡng, xem lịch sử).

Phạm vi KHÔNG làm: đo khí độc cụ thể/ppm chính xác, đo áp suất, nhận diện PPE bằng AI (để ở hướng phát triển: YOLO), cập nhật firmware qua mạng (OTA).

## 2. Kiến trúc

```
[Tầng thiết bị]
  node01 (ESP32 DevKitC 38 chân)                 cam01 (ESP32-CAM OV3660)
   ├─ Khu A: DHT11 #1, MQ-2 #1, relay+quạt A       └─ HTTP /capture, /status
   ├─ Khu B: DHT11 #2, MQ-2 #2, relay+quạt B
   ├─ Cổng: nút xin vào, LED đỏ/xanh
   └─ Còi dùng chung (nối thẳng GPIO27)
          │  MQTT (Wi-Fi 2.4 GHz)                        │ HTTP
          ▼                                              ▼
[Tầng mạng]  Mosquitto broker (laptop, port 1883)
          ▲                     ▲                        ▲
[Tầng ứng dụng – chạy trên laptop]
  server/ (Node.js: MQTT ↔ MongoDB ↔ Socket.IO/REST ↔ Telegram)
  server/public/ (dashboard web)
  vision/ (Python + OpenCV: nhận lệnh capture, lấy ảnh cam01, trả kết quả)
```

### Nguyên tắc thiết kế

1. **An toàn tại biên:** mọi phản ứng khẩn cấp (quạt, còi) do node01 tự quyết theo ngưỡng lưu trong NVS. Server, mạng và broker không bao giờ là điều kiện để hệ thống an toàn.
2. **Thiết bị là nguồn sự thật về trạng thái:** node báo `state` (retained) mỗi khi có thay đổi. Server và dashboard hiển thị theo `state`, không suy ra từ lệnh đã gửi.
3. **Mỗi cơ cấu chấp hành có đúng một chủ:** quạt do logic từng khu quyết định, còi do bộ phân xử còi, đèn cổng do máy trạng thái cổng. Lệnh từ xa chỉ là một nguồn yêu cầu đưa vào chủ đó, không ghi trực tiếp ra chân GPIO.
4. **Mỗi việc chỉ có một luồng:** kiểm tra cổng luôn đi qua node01; tin Telegram chỉ phát từ server.
5. **Fail-safe:** mất cảm biến gas thì bật quạt; mất mạng thì vẫn chạy theo config đã lưu; khởi động thì mọi cơ cấu chấp hành ở trạng thái tắt cho tới khi logic chạy.

## 3. Cấu trúc repo

```
/
├─ docs/
│   └─ SPEC-he-thong-IoT-kho-hoa-chat.md   (file này)
├─ firmware/
│   ├─ node01/                (PlatformIO, board esp32dev, framework arduino)
│   │   ├─ platformio.ini     (env esp32dev + env native để test logic)
│   │   ├─ include/config.example.h   (pin, Wi-Fi, MQTT, ngưỡng mặc định; config.h bị .gitignore)
│   │   ├─ lib/logic/         (C++ thuần, không phụ thuộc Arduino: zone_logic, buzzer_arbiter, gate_fsm)
│   │   ├─ src/               (main.cpp, sensors, actuators, mqtt_link, storage)
│   │   └─ test/              (unit test cho lib/logic, chạy bằng `pio test -e native`)
│   └─ cam01/                 (project PlatformIO từ ví dụ CameraWebServer; Wi-Fi ở include/wifi_config.h)
├─ vision/
│   ├─ requirements.txt
│   ├─ .env.example
│   ├─ vision_service.py
│   ├─ ppe_detect.py          (hàm thuần: ảnh → kết quả, test được offline)
│   └─ samples/               (ảnh mẫu có/không phản quang để chỉnh ngưỡng)
├─ server/
│   ├─ package.json
│   ├─ .env.example
│   ├─ src/
│   │   ├─ index.js           (Express + Socket.IO)
│   │   ├─ mqtt.js            (subscribe, route theo topic)
│   │   ├─ services/          (commands.js, alerts.js, monitor.js – offline/stale)
│   │   ├─ models/            (Mongoose)
│   │   ├─ routes/            (REST API)
│   │   └─ telegram.js
│   └─ public/                (dashboard: index.html, app.js, style.css, snaps/)
├─ shared/
│   └─ contract.js            (topic, giới hạn lệnh, kiểm tra config: dùng chung cho server và sim)
├─ broker/
│   ├─ mosquitto.dev.conf     (phát triển, anonymous)
│   ├─ mosquitto.conf
│   ├─ acl
│   └─ create_users.sh        (tạo broker/passwd, file này bị .gitignore)
└─ tools/
    ├─ sim_node.js            (giả lập node01 + cam01 để phát triển khi chưa có phần cứng)
    └─ sim/logic.js           (logic mục 6.4–6.7 bản JavaScript + test; bản tham chiếu cho firmware)
```

## 4. Phần cứng và gán chân

### 4.1 Danh sách thiết bị

| Thiết bị | SL | Ghi chú |
| --- | --- | --- |
| ESP32 DevKitC 38 chân (ESP32-WROOM-32D, micro-USB); bản 30 chân ban đầu đã hỏng | 1 | node01. Board quá rộng cho breadboard: đặt cạnh, nối bằng dây đầu cái |
| ESP32-CAM, cảm biến OV3660 + đế nạp ESP32-CAM-MB | 1 | cam01; xem mục 7 về OV3660 và cách nạp |
| DHT11 module 3 chân | 2 | Khu A, Khu B |
| MQ-2 module (A0, D0) | 2 | Khu A, Khu B |
| Relay mini 2 kênh 5 V 10 A (BLK, có jumper H/L) | 1 | Quạt A, quạt B; đặt jumper **H** |
| Quạt XD4010S05M (4010, DC 5 V, 0,11 A) | 2 | Gắn vào vách sau mỗi khu; dây xám (hoặc đỏ) +, đen −. Dây quạt ngắn: nối dài dây đen bằng jumper, quấn băng dính |
| Còi TMB12A05 (còi tự kêu 5 V, 2 chân) | 1 | Dùng chung, nối thẳng GPIO (xem 4.3) |
| LED đỏ, LED xanh 5 mm + trở 220 Ω | 1 + 1 (có dự phòng) | Đèn cổng |
| Nút nhấn 4 chân | 1 | Nút "xin vào" (dự phòng: nút BOOT) |
| Trở 10 kΩ, 20 kΩ | 2 + 2 | Chia áp MQ-2 |
| Tụ 470 µF 35 V | 2 | Sát relay và quạt |
| Mạch nguồn breadboard 5 V / 3,3 V (loại MB102) | 1 | Cắm đầu breadboard; cấp từ sạc điện thoại ≥ 2 A qua cổng USB của mạch (xem 4.3) |
| Cảm biến chuyển động HC-SR501 | 1 | Đặt ở cổng: có người tới thì tự kiểm tra (6.7a) |
| Servo SG90 (**tùy chọn**, không có trong bộ hiện tại) | 0–1 | Đẩy cửa mở khi được cấp phép (6.7b); không có thì đèn xanh báo mở khóa |
| Áo phản quang (áo nhân viên môi trường) | 1 | Trang bị bảo hộ dùng khi demo và chụp ảnh hiệu chỉnh |

### 4.2 Gán chân node01

| Chức năng | GPIO | Ghi chú |
| --- | --- | --- |
| DHT11 Khu A (DATA) | 4 | Module có sẵn trở kéo lên |
| DHT11 Khu B (DATA) | 23 | Module có sẵn trở kéo lên |
| MQ-2 Khu A (A0 qua chia áp) | 34 | ADC1, input-only |
| MQ-2 Khu B (A0 qua chia áp) | 35 | ADC1, input-only |
| Relay – quạt A | 26 | cắm vào IN của kênh có quạt Khu A (module đang dùng: IN2) |
| Relay – quạt B | 25 | cắm vào IN của kênh có quạt Khu B (module đang dùng: IN1) |
| Còi (+ vào GPIO, − vào GND) | 27 | Active-high, dòng ra tối đa (xem 4.3) |
| LED đỏ | 33 | qua 220 Ω |
| LED xanh | 32 | qua 220 Ω |
| Nút xin vào | 19 | `INPUT_PULLUP`, nhấn = LOW; dự phòng: nút BOOT GPIO0 |
| HC-SR501 OUT | 22 | `INPUT_PULLDOWN`; OUT ra 3,3 V nên nối thẳng |
| Servo cửa (dây cam, tùy chọn) | 13 | PWM 50 Hz (LEDC); góc đóng/mở `DOOR_CLOSED_DEG` / `DOOR_OPEN_DEG` trong `config.h` |

### 4.3 Lưu ý đấu nối (firmware phải tính tới)

- **Không dùng ADC2** (GPIO 0, 2, 4, 12–15, 25–27) để đọc analog khi bật Wi-Fi. MQ-2 chỉ ở GPIO34/35. GPIO4, 25–27 dùng digital vẫn được.
- **Chia áp MQ-2:** A0 → 10 kΩ → GPIO34; GPIO34 → 20 kΩ → GND. V_adc ≈ V_A0 × 2/3. Dùng `analogSetPinAttenuation(pin, ADC_11db)`, ngưỡng tính theo `gas_raw` (0–4095).
  - Gần mức tối đa ADC bị bão hòa (raw 4095). Mức đó luôn cao hơn `gas_alarm` nên xử lý như báo động, không phải lỗi.
  - Trở 20 kΩ xuống GND giúp phát hiện tuột dây: A0 hở thì raw ≈ 0 (xem 6.3).
- **MQ-2 cần làm nóng:** lần đầu dùng nên cấp điện 24 h để ổn định. Mỗi lần khởi động, bỏ qua gas trong `WARMUP_MS = 60000` (`gas_level: "warmup"`).
- **Relay:** VCC relay nối 5 V, GND chung, GPIO26 nối IN của kênh có quạt Khu A, GPIO25 nối kênh có quạt Khu B. Kênh nào ứng với vít nào tùy module: thử lệnh `1` của firmware hwtest, quạt Khu A phải quay; ngược thì đổi chéo hai dây IN, không cần đụng dây quạt.
  - **Đặt jumper ở H (kích mức cao), `RELAY_ACTIVE_HIGH 1`.** Ở chế độ L, chân IN được kéo lên 5 V; mức HIGH 3,3 V của ESP32 có thể không đủ để nhả relay, nên quạt có thể bật mãi.
  - Ở chế độ H, lúc ESP32 khởi động chân đang thả nổi hoặc ở mức thấp nên relay vẫn nhả, đúng nguyên tắc fail-safe khi khởi động. Firmware vẫn ghi mức "tắt" vào chân trước rồi mới `pinMode(OUTPUT)`.
  - Thử ngay khi có relay: cấp 5 V, nối IN1 lần lượt vào 3V3 và GND của ESP32, nghe relay đóng và nhả đúng.
- **Quạt:** 5 V → COM relay; NO → dây + của quạt (xám hoặc đỏ); dây đen quạt → GND. Quạt không chổi than có mạch điều khiển bên trong nên phải nối đúng cực. Tụ 470 µF đặt giữa 5 V và GND, sát relay và quạt.
- **Còi:** nối thẳng chân + của còi vào GPIO27, chân − vào GND, không cần linh kiện thêm.
  - TMB12A05 là còi tự kêu (có mạch dao động bên trong), có cực: chân dài / dấu + là chân dương. Định mức 5 V khoảng 30 mA; ở 3,3 V thường vẫn kêu nhưng nhỏ hơn.
  - Nếu trên mặt còi có miếng dán ("REMOVE SEAL AFTER WASHING") thì bóc ra, còi kêu to hơn rõ.
  - Firmware gọi `gpio_set_drive_capability(GPIO_NUM_27, GPIO_DRIVE_CAP_3)` để chân cấp được tới khoảng 40 mA.
  - Còi chỉ kêu ngắt quãng (kiểu `alarm` 1 Hz, kiểu `gate` 3 tiếng), không kêu liên tục quá 5 s, để chân GPIO không phải chịu dòng lâu.
  - Nếu là module 3 chân (VCC, GND, I/O): VCC nối 5 V, GND, I/O nối GPIO27. Module loại này có sẵn transistor nên kêu to; nhiều module kích mức thấp, khi đó đặt `BUZZER_ACTIVE_HIGH 0`.
  - Thử ngay khi có đồ. Nếu còi quá nhỏ hoặc không kêu, chấp nhận cảnh báo tại chỗ chỉ bằng LED đỏ nhấp nháy + quạt. Không nối còi song song với quạt trên relay, vì khi đó không điều khiển riêng được.
- **HC-SR501:** VCC nối **thanh 5 V** (module cần 4,5–20 V, không chạy ổn ở 3,3 V), GND, OUT nối GPIO22. Chân OUT ra 3,3 V nên nối thẳng vào ESP32 được.
  - Jumper chọn chế độ đặt ở **H (lặp lại)**: còn người cử động thì OUT giữ mức cao, không bật tắt liên tục.
  - Biến trở thời gian (Tx) vặn hết về nhỏ nhất (khoảng 3 s); biến trở độ nhạy (Sx) vặn nhỏ để chỉ bắt trong khoảng 1–2 m.
  - Mô hình nằm trên bàn và người xung quanh đi lại nhiều: quấn một ống giấy quanh mắt cảm biến, hướng thẳng vào chỗ người đứng trước cổng, để thu hẹp góc nhìn.
  - Sau khi cấp điện, module cần khoảng 1 phút để ổn định và có thể báo bừa trong lúc đó (firmware bỏ qua 60 s đầu).
- **Servo SG90 (tùy chọn, `ENABLE_DOOR_SERVO 1`; mặc định 0 và GPIO13 bỏ trống):** dây đỏ → thanh 5 V, nâu → GND, cam → GPIO13. Tín hiệu 3,3 V điều khiển được SG90.
  - Servo kéo khoảng 0,5 A lúc bắt đầu quay: đặt 1 tụ 470 µF giữa 5 V và GND sát servo.
  - Cửa bìa dán bản lề bằng băng dính ở một cạnh; servo dán phía trong vách, tay servo đẩy cửa. Lắp tay servo khi servo đang ở góc đóng (sau khi cấp điện firmware đưa về `DOOR_CLOSED_DEG`), rồi chỉnh `DOOR_OPEN_DEG` cho vừa.
  - Lúc cấp điện servo có thể giật nhẹ một cái, bình thường.
- **DHT11:** VCC nối **thanh 3,3 V**, không nối 5 V. Module có trở kéo chân DATA lên VCC; nếu VCC là 5 V thì chân DATA đưa 5 V vào GPIO, quá mức chịu đựng của ESP32. DHT11 chạy tốt ở 3,3 V với dây ngắn.
- Đọc mỗi DHT11 tối đa 1 lần/giây; giá trị NaN thì không cập nhật, đếm lỗi (xem 6.3).
- **Nguồn:** dùng mạch nguồn breadboard (MB102) cắm ở một đầu breadboard, không phải cắt dây.
  - Dòng trên thanh 5 V: 2 quạt 2 × 0,11 A + 2 MQ-2 khoảng 2 × 0,15 A + 2 cuộn relay khoảng 2 × 0,07 A ≈ **0,66 A**; nếu lắp servo thì cộng khoảng 0,5 A lúc quay (dưới 1 s) ≈ 1,2 A đỉnh. ESP32-CAM cấp riêng qua đế MB nên không tính vào đây.
  - **Cấp điện cho mạch nguồn qua cổng USB của nó từ sạc điện thoại ≥ 2 A.** Khi cấp qua USB, 5 V đi thẳng ra thanh nguồn. **Không** cấp qua jack DC tròn: đường đó đi qua IC ổn áp AMS1117 chỉ chịu khoảng 0,7 A và rất nóng, không đủ cho quạt + MQ-2. Nếu cổng USB của mạch là USB-A cái thì cần dây USB A–A; nếu là micro-USB/Type-C thì dùng dây sạc thường.
  - Đặt jumper: một bên thanh nguồn **5 V** (MQ-2, VCC relay, COM relay cho quạt, VCC HC-SR501), bên kia **3,3 V** (DHT11).
  - Trước khi cắm mạch nguồn vào breadboard, kiểm tra ký hiệu +/− trên mạch khớp với vạch đỏ/xanh của breadboard (có loại bị ngược).
  - **ESP32 node01 cấp điện riêng qua cổng USB của nó** (laptop khi nạp code và xem Serial, hoặc cổng thứ 2 của sạc khi chạy độc lập). Nối GND của ESP32 vào thanh GND breadboard để chung đất. **Không** nối thanh 5 V vào chân VIN khi ESP32 đang cắm USB.
  - Khi chạy demo, bật cả 2 quạt khoảng 5 phút: ESP32 không tự khởi động lại và quạt quay đều là nguồn đạt.

## 5. Hợp đồng MQTT

### 5.1 Quy ước

- Topic: `hazmat/{zone}/{node_id}/{type}`.
  - `zone` ∈ `khuA`, `khuB`, `cong` (điểm đo), `sys` (cấp thiết bị).
  - `node_id` ∈ `node01`, `cam01`.
- Payload là JSON UTF-8, **trừ `status` là chuỗi thuần** `online` / `offline`.
- Client ID cố định: `node01`, `vision`, `server`. `clean session = true`, nên lệnh cũ không được giao lại sau khi kết nối lại. Keepalive: node01 5 s, các client khác 10 s.
- Định danh:
  - `cmd_id` do server sinh (UUID).
  - `event_id` cổng do node sinh: `g-{boot}-{n}`.
  - `alert_id`: `node01-{boot}-{n}`.
  - `boot` là số lần khởi động lưu trong NVS, nên mã không trùng qua các lần reset.
- Thời gian: node gửi `uptime_ms`; server gắn `ts` theo giờ server khi nhận. Node không cần NTP.

### 5.2 Danh sách topic

| Topic | Chiều | QoS | Retained | Mô tả |
| --- | --- | --- | --- | --- |
| `hazmat/{khuA,khuB}/node01/telemetry` | node → server | 0 | không | Số đo, mỗi `interval_ms` |
| `hazmat/{khuA,khuB,cong,sys}/node01/state` | node → server | 1 | **có** | Trạng thái thật; gửi khi thay đổi + mỗi 60 s |
| `hazmat/{khuA,khuB}/node01/alert` | node → server | 1 | không | Sự kiện cảm biến (gas, nhiệt, lỗi, config) |
| `hazmat/cong/node01/gate` | node → server | 1 | không | Kết quả cuối mỗi lượt kiểm tra cổng |
| `hazmat/{khuA,khuB,cong,sys}/node01/cmd` | server → node | 1 | không | Lệnh |
| `hazmat/{khuA,khuB,cong,sys}/node01/ack` | node → server | 1 | không | Xác nhận lệnh |
| `hazmat/{khuA,khuB}/node01/config` | server → node | 1 | **có** | Ngưỡng, chu kỳ (bản mong muốn) |
| `hazmat/sys/node01/status` | node → server | 1 | **có** | `online` / `offline` (LWT) |
| `hazmat/sys/node01/info` | node → server | 1 | **có** | Phiên bản firmware, IP, lý do reset |
| `hazmat/cong/cam01/cmd` | node01, server → vision | 1 | không | Yêu cầu chụp |
| `hazmat/cong/cam01/vision` | vision → node01, server | 1 | không | Kết quả phân tích ảnh |
| `hazmat/sys/cam01/status` | vision → server, node01 | 1 | **có** | `online` / `offline` của camera |

`hazmat/sys/cam01/status` do **dịch vụ vision** publish (ESP32-CAM chạy CameraWebServer không có MQTT). Vision đặt LWT `offline` cho topic này, nên tắt vision thì camera cũng được coi là offline.

### 5.3 Payload

```jsonc
// hazmat/khuA/node01/telemetry
{"node":"node01","zone":"khuA","seq":1532,"uptime_ms":845000,
 "t":28.4,"h":61.0,"gas_raw":812,"gas_level":"normal","rssi":-58}
// gas_level: normal | warn | alarm | warmup | fault
// t, h = null khi DHT11 lỗi; gas_raw = null khi MQ-2 lỗi

// hazmat/khuA/node01/state  (retained)
{"zone":"khuA","level":"normal","fan":1,"fan_reason":"manual","mode":"MANUAL",
 "override_s":540,"temp_high":false,"humid_high":false,"dht":"ok","mq2":"ok","cfg_ver":3}
// fan_reason: alarm | purge | manual | fault | auto      (xem bảng 6.5)
// override_s: số giây ghi đè tay còn lại, 0 khi AUTO
// dht: ok | error;  mq2: ok | warmup | error

// hazmat/sys/node01/state  (retained)
{"buzzer":1,"buzzer_reason":"alarm","silenced_s":0,"alarm_zones":["khuA"]}
// buzzer_reason: alarm | gate | test | null

// hazmat/cong/node01/state  (retained)
{"gate":"checking","event_id":"g-12-45","led":"red_blink","cam":"online",
 "door":"closed","safe":false,"unsafe_zones":["khuA"],"pir":"on","motion":1}
// gate: idle | checking | granted | denied;  led: off | green | red | red_blink
// door: open | closed;  safe/unsafe_zones: liên động 6.7b
// pir: on | off | warmup (tự kiểm tra bằng cảm biến chuyển động);  motion: 1 khi đang có người

// hazmat/khuA/node01/alert
{"alert_id":"node01-12-77","node":"node01","zone":"khuA","type":"gas_alarm",
 "severity":"critical","value":1912,"threshold":1800,"prev":"warn",
 "uptime_ms":846000,"queued":false}
// queued: true nếu bản tin bị đệm khi mất mạng và gửi bù

// hazmat/cong/node01/gate
{"event_id":"g-12-45","source":"button","result":"denied","reason":"no_ppe","latency_ms":820}
// source: button | pir | dashboard | telegram
// result: granted | denied;  reason: ppe_ok | no_ppe | timeout | cam_error | zone_unsafe
// reason = zone_unsafe thì có thêm "zones":["khuA"]

// hazmat/khuA/node01/cmd
{"cmd_id":"5f0c…","action":"fan","value":"on","duration_s":600,"source":"dashboard"}

// hazmat/khuA/node01/ack
{"cmd_id":"5f0c…","ok":true,"state":{ /* state mới nhất của zone đó */ }}
{"cmd_id":"6a1d…","ok":false,"reason":"alarm_active"}
// ack của gate_check có thêm "event_id"

// hazmat/khuA/node01/config  (retained)
{"cfg_ver":4,"gas_warn":1000,"gas_alarm":1500,"gas_hyst":150,
 "t_max":35,"h_max":0,"interval_ms":2000,"purge_s":60}

// hazmat/sys/node01/info  (retained)
{"fw":"1.1.0","ip":"192.168.1.50","mac":"24:6F:28:AA:BB:CC","boot":12,
 "reset_reason":"power_on","heap":182000}

// hazmat/cong/cam01/cmd
{"event_id":"g-12-45","action":"capture","source":"button"}

// hazmat/cong/cam01/vision
{"event_id":"g-12-45","source":"button","ppe":false,"bright_ratio":0.004,"threshold":0.02,
 "latency_ms":640,"img":"snaps/g-12-45.jpg","error":null}
// error: null | "cam_unreachable" | "decode_failed"

// hazmat/sys/node01/status  (retained, chuỗi thuần)
online
```

### 5.4 Loại cảnh báo

| type | Nguồn | Mức | Khi nào |
| --- | --- | --- | --- |
| `gas_warn` | node | warning | Vào WARN (từ NORMAL, hoặc từ ALARM xuống, khi đó `prev:"alarm"`) |
| `gas_alarm` | node | critical | Vào ALARM |
| `gas_clear` | node | info | Về NORMAL |
| `temp_high` / `temp_clear` | node | warning / info | `t > t_max` / `t < t_max − 1` |
| `humid_high` / `humid_clear` | node | warning / info | `h > h_max` / `h < h_max − 3` (chỉ khi `h_max > 0`) |
| `sensor_error` / `sensor_ok` | node | warning / info | DHT11 hoặc MQ-2 lỗi / phục hồi; `value` = `"dht"` hoặc `"mq2"` |
| `config_rejected` | node | warning | Config không hợp lệ; có trường `reason` |
| `device_offline` / `device_online` | server | critical / info | Theo `status` của node01, cam01 |
| `data_stale` | server | warning | Node online nhưng một khu không có telemetry quá 3 × `interval_ms` |
| `ppe_violation` | server | warning | Bản tin `gate` có `reason:"no_ppe"` |
| `entry_blocked` | server | warning | Bản tin `gate` có `reason:"zone_unsafe"` (liên động chặn cửa); `value` = các khu chưa an toàn |
| `gate_error` | server | warning | Bản tin `gate` có `reason` là `timeout` hoặc `cam_error` |

### 5.5 Lệnh

| Topic `cmd` | action | value / tham số | Hành vi | Từ chối (`reason`) |
| --- | --- | --- | --- | --- |
| `khuA`, `khuB` | `fan` | `on`/`off`, `duration_s` (mặc định 600, 30–3600) | Ghi đè tay, chuyển MANUAL; hết hạn tự về AUTO | `alarm_active`, `purge_active` (khi `off`) |
| `khuA`, `khuB` | `mode` | `AUTO` | Hủy ghi đè | — |
| `sys` | `silence` | `duration_s` (mặc định 300, 30–1800) | Tắt tiếng còi báo động; quạt không đổi | `no_alarm` |
| `sys` | `buzzer` | `test`, `duration_s` (1–5) | Thử còi | — |
| `sys` | `reboot` | — | Gửi ack rồi khởi động lại sau 1 s | — |
| `cong` | `gate_check` | — | Như bấm nút, `source` lấy từ lệnh | `gate_busy` |
| `cong` | `gate_led` | `green`/`red`/`off`, `duration_s` (1–10) | Thử đèn, chỉ khi cổng IDLE | `gate_busy` |
| `cong` | `door` | `open` (`duration_s` 1–10, mặc định 5) / `close` | Thử cửa, chỉ khi cổng IDLE **và kho an toàn** | `gate_busy`, `zone_unsafe` |
| `cong` | `pir` | `on`/`off` | Bật/tắt tự kiểm tra khi có người; lưu NVS (mặc định bật) | — |

Áp dụng cho mọi lệnh:

- Action lạ → `unknown_action`; tham số sai → `bad_value`.
- JSON hỏng hoặc thiếu `cmd_id` → không có ack, chỉ ghi log Serial.
- Node nhớ 8 `cmd_id` gần nhất. Lệnh trùng (QoS 1 có thể giao 2 lần) thì gửi lại ack cũ, không thực hiện lại.

## 6. Firmware node01

### 6.1 Thư viện và cấu trúc

- PlatformIO, `board = esp32dev`, `framework = arduino`.
- Thư viện: `256dpi/MQTT@^2.5`, `bblanchon/ArduinoJson@^7`, `adafruit/DHT sensor library` (+ `Adafruit Unified Sensor`), `Preferences` (có sẵn). Không dùng PubSubClient vì nó không publish được QoS 1, trong khi alert/gate/ack/state cần QoS 1 (mục 5.1).
- Mạng chạy trong một task FreeRTOS riêng (`netTask`, core 0): giữ Wi-Fi, kết nối MQTT (`setOptions(keepalive 5 s, clean session, timeout 5 s)`; `MQTT_HOST` là `"auto"` (mặc định: gửi UDP broadcast `hazmat?` tới cổng 47883, server trả `hazmat-broker <port>`), IP cố định, hoặc `tên-máy.local` (mDNS), buffer 1024 B, LWT), subscribe, publish. `loop()` trên core 1 chỉ đọc cảm biến, chạy logic, ghi GPIO, nên Wi-Fi hoặc broker chậm không làm trễ quạt/còi.
- Hai task trao đổi qua 2 hàng đợi: `inbox` (8 bản tin nhận) và `outbox` (24 bản tin gửi), mỗi phần tử `{topic[64], payload[640]}`. `loop()` không bao giờ chờ mạng; outbox đầy thì bỏ telemetry, còn alert vào bộ đệm 20 bản của mục 6.9. Task mạng tăng một bộ đếm "thế hệ kết nối" mỗi lần nối lại để `loop()` biết phải gửi lại info, state và bộ đệm.
- Logic quyết định (6.4–6.7) nằm trong `lib/logic`. Đây là các hàm thuần nhận (trạng thái, đầu vào, thời điểm) và trả quyết định, không gọi GPIO hay `millis()`. Có unit test chạy trên máy bằng `pio test -e native`. `tools/sim_node.js` phải làm theo đúng các bảng này.

### 6.2 Vòng lặp

- Không chặn: dùng `millis()`, không `delay()` dài.
- Task watchdog 10 s (`esp_task_wdt`).
- Logic cục bộ chạy mọi lúc, không phụ thuộc trạng thái Wi-Fi/MQTT.
- Thứ tự mỗi vòng: đọc cảm biến → cập nhật máy trạng thái → tính đầu ra (quạt, còi, đèn) → ghi GPIO → xử lý mạng.

### 6.3 Cảm biến và phát hiện lỗi

- **MQ-2:** lấy mẫu mỗi 100 ms, `gas_raw` = trung bình trượt 5 mẫu.
  - raw < 20 liên tục 5 s → `mq2 = error` (tuột dây; không khí sạch có thể chỉ đọc 50–60 nên ngưỡng phải thấp hơn hẳn), alert `sensor_error`.
  - Hết lỗi: raw ≥ 50 liên tục 5 s → `sensor_ok`, rồi làm nóng lại 60 s.
- **DHT11:** đọc mỗi 2 s.
  - NaN thì giữ giá trị cũ. 5 lần lỗi liên tiếp → `dht = error`, telemetry gửi `t`, `h` = null, alert `sensor_error`.
  - Đọc được lại 1 lần → `sensor_ok`.

### 6.4 Máy trạng thái gas (mỗi khu)

Trạng thái: `WARMUP`, `NORMAL`, `WARN`, `ALARM`, `FAULT`.

| Từ | Sang | Điều kiện |
| --- | --- | --- |
| WARMUP | NORMAL | Hết `WARMUP_MS` (sau đó xét ngay ngưỡng) |
| NORMAL | WARN | `gas ≥ gas_warn` trong 5 mẫu liên tiếp (0,5 s) |
| NORMAL, WARN | ALARM | `gas ≥ gas_alarm` trong 2 mẫu liên tiếp (0,2 s) |
| ALARM | WARN | `gas < gas_alarm − gas_hyst` liên tục 3 s |
| WARN | NORMAL | `gas < gas_warn − gas_hyst` liên tục 3 s |
| bất kỳ | FAULT | `mq2 = error` |
| FAULT | WARMUP | MQ-2 phục hồi |

- Mỗi lần đổi giữa NORMAL, WARN và ALARM gửi một alert (`gas_warn`, `gas_alarm`, `gas_clear`).
- Rời ALARM thì bắt đầu đếm `purge_s`.
- Nhiệt độ: `t > t_max` → `temp_high = true` + alert; `t < t_max − 1` → `false` + `temp_clear`.
- Độ ẩm (chỉ khi `h_max > 0`): `h > h_max` → `humid_high = true` + alert; `h < h_max − 3` → `false` + `humid_clear`. Đổi `h_max` về 0 khi đang cao thì hạ cờ, không gửi alert.

### 6.5 Bảng quyết định quạt (mỗi khu, xét từ trên xuống, dừng ở dòng đầu tiên đúng)

| Ưu tiên | Điều kiện | Quạt | `fan_reason` | Lệnh `fan off` |
| --- | --- | --- | --- | --- |
| 1 | `level = ALARM` | BẬT | `alarm` | Từ chối `alarm_active` |
| 2 | Chưa hết `purge_s` sau khi rời ALARM | BẬT | `purge` | Từ chối `purge_active` |
| 3 | MANUAL, ghi đè còn hạn | Theo lệnh | `manual` | Chấp nhận |
| 4 | AUTO, `level = FAULT` | BẬT | `fault` | Chấp nhận (thành MANUAL) |
| 5 | AUTO, `level = WARN` hoặc `temp_high` hoặc `humid_high` | BẬT | `auto` | Chấp nhận (thành MANUAL) |
| 6 | AUTO, còn lại (kể cả WARMUP) | TẮT | `auto` | Chấp nhận (thành MANUAL) |

- Lệnh `fan on` luôn được chấp nhận.
- Ghi đè tay vẫn được giữ trong lúc ALARM (dòng 1 thắng) và có hiệu lực lại sau khi hết purge nếu còn hạn.

### 6.6 Bộ phân xử còi (cấp node)

```
alarm_any = có khu ở ALARM
buzzer    = (alarm_any và không trong thời gian silence)  → kiểu "alarm": kêu 1 Hz
          hoặc cổng vừa từ chối (2 s)                     → kiểu "gate": 3 tiếng ngắn
          hoặc đang thử còi                               → kiểu "test": kêu 2 Hz, tối đa 5 s
```

- Có nhiều nguồn cùng lúc thì `alarm` ưu tiên cao nhất.
- `silence` chỉ hợp lệ khi `alarm_any`.
- Thêm một khu **mới** vào ALARM thì hủy silence và còi kêu lại. Hết mọi ALARM thì xóa silence.

### 6.7 Máy trạng thái cổng

| Từ | Sự kiện | Sang | Hành động |
| --- | --- | --- | --- |
| IDLE | Nút (debounce 50 ms), PIR hoặc `gate_check`, **kho chưa an toàn** | DENIED | `reason: zone_unsafe` + `zones`; không chụp |
| IDLE | Như trên, kho an toàn, camera online | CHECKING | Tạo `event_id`, publish `cam01/cmd`, LED đỏ nhấp nháy 2 Hz |
| IDLE | Như trên nhưng camera offline | DENIED | `reason: cam_error` |
| CHECKING | `vision` cùng `event_id`, `error = null`, `ppe = true`, kho vẫn an toàn | GRANTED | LED xanh + **mở khóa cửa** 5 s |
| CHECKING | `vision` cùng `event_id`, `error = null`, `ppe = true`, kho vừa thành chưa an toàn | DENIED | `reason: zone_unsafe` (kiểm tra lại vì gas có thể tăng trong lúc chụp) |
| CHECKING | `vision` cùng `event_id`, `error = null`, `ppe = false` | DENIED | `reason: no_ppe` |
| CHECKING | `vision` cùng `event_id`, `error ≠ null` | DENIED | `reason: cam_error` |
| CHECKING | Quá 5 s | DENIED | `reason: timeout` |
| GRANTED, DENIED | Sau 5 s | IDLE | Tắt đèn, đóng cửa |

- Vào GRANTED hoặc DENIED thì publish bản tin `gate`.
- DENIED: LED đỏ 5 s và còi kiểu `gate`.
- Khi cổng không ở IDLE: nút bị bỏ qua, `gate_check` bị từ chối `gate_busy`.
- Bản tin `vision` có `event_id` không khớp lượt đang chờ thì bỏ qua (ví dụ ảnh chụp hiệu chỉnh từ server).
- Trạng thái camera lấy từ `hazmat/sys/cam01/status`. Mất kết nối MQTT thì coi camera offline (không gửi được lệnh chụp), nên cổng từ chối ngay với `cam_error`.

### 6.7a Cảm biến chuyển động ở cổng

HC-SR501 là thêm một nguồn yêu cầu kiểm tra cổng (`source: "pir"`), đi vào đúng máy trạng thái 6.7 như nút bấm. Logic nằm trong `MotionTrigger` (`lib/logic`, `tools/sim/logic.js`).

| Quy tắc | Giá trị |
| --- | --- |
| Bỏ qua sau khi khởi động | `PIR_WARMUP_MS` = 60 s; sau đó phải thấy OUT ở mức thấp một lần mới bắt đầu tính |
| Xác nhận có người | OUT cao liên tục ≥ `PIR_CONFIRM_MS` = 300 ms (lọc nhiễu khi relay đóng cắt) |
| Kích | Chỉ ở cạnh lên của "có người": một người đứng lâu trước cổng chỉ được kiểm tra một lần. Muốn kiểm tra lại thì bấm nút |
| Khi cổng bận | Cạnh lên bị bỏ qua (không xếp hàng) |
| Nghỉ | `PIR_COOLDOWN_MS` = 5 s kể từ khi cổng về IDLE (sau bất kỳ lượt nào) |
| Bật/tắt | Lệnh `pir` (dashboard, Telegram `/pir on|off`), lưu NVS. Khi tắt vẫn báo `motion` trong state nhưng không kích |
| Camera offline | Vẫn kích như nút bấm → từ chối ngay với `cam_error` |

Camera không chạy xử lý liên tục: ESP32-CAM chỉ ở chế độ chờ (giữ Wi-Fi, không stream), dịch vụ vision chỉ chụp và phân tích khi có lệnh `capture`. PIR nối vào node01 chứ không nối vào camera; node01 quyết định lúc nào gọi camera. Không cho camera ngủ sâu, vì đánh thức + kết nối lại Wi-Fi mất 2–4 s, vượt NFR-7.

### 6.7b Liên động an toàn và cửa

Cửa chỉ mở khi **cả hai điều kiện** đúng: người vào có phản quang **và** kho an toàn. Logic: `ZoneLogic::entrySafe`, `GateLogic::unsafeMask` / `unsafeZones`.

| Trạng thái một khu | An toàn để vào? | Lý do |
| --- | --- | --- |
| ALARM | Không | Đang rò rỉ |
| Đang thông gió sau báo động (`purge_s`) | Không | Gas có thể chưa hết |
| MQ-2 lỗi (FAULT) | Không | Không đo được thì không xác nhận được an toàn |
| MQ-2 đang làm nóng (WARMUP) | Không | Như trên |
| WARN | Có | Dưới ngưỡng báo động |
| DHT11 lỗi, nhiệt độ cao | Có | Không đe dọa người vào ngay |

- Kiểm tra an toàn **trước** khi chụp (kho chưa an toàn thì không cần chụp) và **lần nữa** khi có kết quả có phản quang. Nếu đã chụp mà không có phản quang thì báo `no_ppe` (để ghi nhận vi phạm), kể cả khi kho vừa thành chưa an toàn trong lúc chụp.
- Cửa mở khóa trong suốt GRANTED (5 s) rồi tự khóa; khởi động luôn khóa. Không có servo thì đèn xanh là chỉ báo mở khóa (sáng cả khi thử bằng lệnh `door`); có servo thì servo đẩy cửa mở. Đang mở mà kho chuyển sang chưa an toàn thì để hết 5 s chứ không đóng sập vào người.
- Lệnh thử cửa `door` cũng tuân theo liên động. Không có lệnh mở cửa từ Telegram (tránh mở cửa kho từ xa qua chat).
- Ngoài thực tế liên động chỉ chặn **chiều vào**; chiều ra luôn phải mở được (thoát hiểm). Mô hình chỉ làm chiều vào.

### 6.8 Config

- Chỉ nhận object đầy đủ.
- Điều kiện hợp lệ:
  - `cfg_ver > 0`
  - `0 < gas_hyst < gas_warn < gas_alarm ≤ 4095`
  - `0 < t_max ≤ 80`
  - `h_max = 0` (tắt) hoặc `20 ≤ h_max ≤ 95`
  - `interval_ms ∈ [500, 60000]`
  - `purge_s ∈ [0, 600]`
- Không hợp lệ → giữ config cũ, gửi `config_rejected` với `reason`. Cùng một bản sai (retained) chỉ báo một lần, không báo lại sau mỗi lần kết nối.
- `cfg_ver` trùng bản đang lưu → bỏ qua (tránh ghi flash lặp mỗi lần kết nối lại, vì config là retained).
- Khác → lưu NVS (namespace theo zone), áp dụng ngay không reset, cập nhật `cfg_ver` trong `state`.
- Chưa có config trong NVS → dùng mặc định của khu trong `config.h` (`DEF_A_*`, `DEF_B_*`), `cfg_ver = 0`.

### 6.8a Hồ sơ hai khu

Mỗi khu giả định chứa một loại hóa chất, nên có ngưỡng mặc định riêng (`ZONE_DEFAULT_CONFIG` trong `shared/contract.js`; firmware giữ bản giống hệt trong `config.h`):

| | Khu A: chất dễ cháy | Khu B: chất kỵ ẩm |
| --- | --- | --- |
| `gas_warn` / `gas_alarm` | 1000 / 1500 (báo sớm hơn) | 1200 / 1800 |
| `t_max` | 35 °C | 40 °C |
| `h_max` | 0 (chỉ hiển thị độ ẩm) | 70 % (vượt thì cảnh báo, bật quạt thông gió) |
| `purge_s` | 60 s | 30 s |

- Ngưỡng gas là số ADC, chốt lại sau khi hiệu chỉnh (13.3).
- Server tạo config theo hồ sơ khi khởi tạo dữ liệu. Config cũ chưa có `h_max` được thay bằng hồ sơ mặc định và tăng `cfg_ver`.

### 6.9 Kết nối

- Wi-Fi tự kết nối lại. MQTT thử lại mỗi 5 s, không chặn quá 2 s mỗi lần.
- LWT: `hazmat/sys/node01/status` = `offline`, retained, QoS 1.
- Sau khi kết nối:
  1. Publish `online`, `info` và `state` của cả 4 zone (đều retained).
  2. Subscribe `hazmat/+/node01/cmd`, `hazmat/+/node01/config`, `hazmat/cong/cam01/vision`, `hazmat/sys/cam01/status`.
- Telemetry: mỗi `interval_ms` gửi 1 bản tin cho từng khu, `seq` tăng dần riêng mỗi khu. Không đệm khi mất mạng.
- Alert và `gate`: khi mất MQTT, đệm tối đa 20 bản tin trong RAM (vòng, mất bản cũ nhất); kết nối lại thì gửi bù với `queued: true`.
- `state`: publish khi có trường thay đổi (`override_s` và `silenced_s` không tính là thay đổi), và mỗi 60 s.

### 6.10 Serial log và cấu hình

- Serial 115200: số đo mỗi chu kỳ, chuyển trạng thái (gas, quạt, còi, cổng) kèm `millis()`, trạng thái kết nối, lệnh nhận được. Log này dùng để đo độ trễ ở mục 13.
- Wi-Fi, MQTT host/user/pass, `FW_VERSION` đặt trong `include/config.h` (bị .gitignore). Commit `config.example.h`.

## 7. ESP32-CAM (cam01)

- `firmware/cam01`: project PlatformIO dựng từ ví dụ **CameraWebServer** của Arduino-ESP32, đã chọn sẵn board AI-Thinker, ảnh VGA (bản gốc hạ xuống QVGA), Wi-Fi lấy từ `include/wifi_config.h`, mất Wi-Fi quá 30 s thì tự khởi động lại. Nạp bằng `pio run -t upload`, IP in ra Serial. Đặt IP cố định (DHCP reservation trên router).
- **Cảm biến OV3660:** CameraWebServer tự nhận OV3660 và khi đó tự đặt lật dọc, tăng độ sáng 1 bậc, **giảm độ bão hòa 2 bậc**. Ảnh nhạt màu hơn OV2640, nên vùng trắng/xám dễ bị coi là phản quang. Bắt buộc hiệu chỉnh `S_MAX`, `V_MIN`, `RATIO_THRESHOLD` bằng ảnh chụp từ chính camera này (mục 8); giá trị mặc định chỉ là điểm bắt đầu. OV3660 nóng hơn OV2640 khi chạy lâu; để module thoáng.
- **Nạp firmware bằng đế ESP32-CAM-MB:** cắm ESP32-CAM lên đế (camera hướng ra ngoài, đúng chiều chân), cắm micro-USB vào laptop, chọn board `AI Thinker ESP32-CAM`, nạp. Nếu bị kẹt ở `Connecting...` thì nhấn giữ nút IO0 trên đế, nhấn nhả RST trên ESP32-CAM, rồi nhả IO0. Nạp xong nhấn RST để chạy, mở Serial 115200 để lấy IP.
- **Nguồn ESP32-CAM:** để luôn trên đế MB, cấp qua micro-USB từ sạc điện thoại (cổng thứ 2) hoặc laptop. Dây USB nên ngắn; camera hay tự khởi động lại (lỗi brownout) nếu nguồn yếu hoặc dây mảnh, dài.
- Endpoint dùng:
  - `GET http://CAM_HOST/capture`: JPEG.
  - `GET http://CAM_HOST/status`: JSON nhẹ, dùng để ping.
  - Đèn flash: `GET http://CAM_HOST/control?var=led_intensity&val=255` nếu firmware hỗ trợ; nếu không thì chụp không flash.
- Độ phân giải: VGA (640×480) để xử lý nhanh.
- CameraWebServer chỉ phục vụ tốt 1 client: không mở luồng stream trên trình duyệt trong lúc demo.

## 8. Dịch vụ vision (Python)

- Python 3.10+, `opencv-python`, `numpy`, `paho-mqtt>=2`, `requests`, `python-dotenv`.
- `.env`: `MQTT_HOST`, `MQTT_PORT`, `MQTT_USER`, `MQTT_PASS`, `CAM_HOST`, `SNAP_DIR=../server/public/snaps`, `S_MAX=60`, `V_MIN=220`, `RATIO_THRESHOLD=0.02`, `ROI=0.25,0.2,0.75,0.8` (x1,y1,x2,y2 theo tỉ lệ ảnh).
- Kết nối MQTT với LWT `hazmat/sys/cam01/status` = `offline` (retained).
- Luồng:
  1. Subscribe `hazmat/cong/cam01/cmd`, nhận `action: "capture"`. Xử lý tuần tự từng lệnh (hàng đợi), vì camera chỉ chụp được một ảnh một lúc.
  2. Bật flash (nếu được) → `GET /capture` (timeout 3 s) → tắt flash.
  3. `ppe_detect.detect(img)`: cắt ROI → HSV → mask `S ≤ S_MAX & V ≥ V_MIN` → morphology open (kernel 3×3) → `bright_ratio = mask_pixels / roi_pixels` → `ppe = bright_ratio ≥ RATIO_THRESHOLD`.
  4. Lưu ảnh (vẽ khung ROI, tô mask) vào `SNAP_DIR/{event_id}.jpg`.
  5. Publish `hazmat/cong/cam01/vision`, giữ nguyên `event_id` và `source` của lệnh, kèm `latency_ms` tính từ lúc nhận lệnh.
  6. Lỗi HTTP → `ppe: false, error: "cam_unreachable"`; ảnh không giải mã được → `error: "decode_failed"`.
- Ping `GET /status` mỗi 3 s (timeout 2 s); 2 lần lỗi liên tiếp → `offline`, 1 lần thành công → `online`. Chỉ publish khi đổi trạng thái (retained).
- CLI chạy offline: `python ppe_detect.py samples/*.jpg` in ratio và kết quả từng ảnh. Tên file chứa `ppe` hoặc `noppe` để tính accuracy và ma trận nhầm lẫn.
- **Ảnh hiệu chỉnh với áo phản quang thật** (áo nhân viên môi trường: nền cam/vàng huỳnh quang + dải phản quang bạc):
  - Phần nhận là **dải bạc** (sáng, ít màu khi có flash). Nền cam/vàng có độ bão hòa cao nên mask `S ≤ S_MAX` tự loại.
  - Phản quang chỉ sáng mạnh khi đèn chiếu cùng hướng với camera, nên luôn bật flash và đứng cách camera 0,5–1,5 m. Dải bẩn hoặc mòn sẽ yếu hơn: thử trước.
  - Camera đặt thấp thì ngửa lên khoảng 20–30° để thấy ngực người đứng trước bàn; người đứng giữa khung hình (ROI mặc định là vùng giữa).
  - Bộ ảnh `noppe` **phải có áo trắng hoặc áo sáng màu**: đây là trường hợp dễ nhận nhầm nhất, nhất là với OV3660 (ảnh nhạt màu). Ví dụ 10 ảnh mặc áo phản quang (`ppe_*.jpg`), 5 ảnh áo trắng và 5 ảnh áo tối (`noppe_*.jpg`), cùng khoảng cách và ánh sáng lúc demo.
- (Mở rộng nếu kịp) chế độ 2 ảnh: chụp có flash và không flash, dùng độ chênh độ sáng trong mask để loại áo trắng/đốm phản chiếu.

## 9. Backend (Node.js)

- Node 18+, `express`, `mqtt`, `mongoose`, `socket.io`, `node-telegram-bot-api`, `dotenv`, `cookie-parser`; dùng `crypto.randomUUID`.
- `.env`: `PORT=3000`, `MONGO_URL=mongodb://localhost:27017/hazmat`, `MQTT_URL=mqtt://localhost:1883`, `MQTT_USER`, `MQTT_PASS`, `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_IDS` (phân tách bằng dấu phẩy), `ACK_TIMEOUT_MS=3000`, `ADMIN_PASSWORD`, `SESSION_SECRET`.

### 9.1 Collections

| Collection | Trường chính |
| --- | --- |
| `points` | `zone` (unique), `node_id`, `ten_hien_thi`, `sensors` (mảng), `config` (bản mong muốn, có `cfg_ver`), `state` (bản `state` mới nhất), `last` (telemetry mới nhất), `last_at`, `stale` (bool) |
| `devices` | `node_id` (unique), `loai` (`sensor`/`camera`), `online`, `last_seen`, `info` |
| `telemetry` | `zone`, `node_id`, `seq`, `t`, `h`, `gas_raw`, `gas_level`, `rssi`, `ts`. Index `{zone, ts}`; TTL 7 ngày |
| `alerts` | `alert_id` (unique), `zone`, `node_id`, `type`, `severity`, `value`, `threshold`, `origin` (`device`/`server`), `queued`, `ts`, `ack_by`, `ack_at` |
| `commands` | `cmd_id`, `zone`, `action`, `value`, `duration_s`, `source` (`dashboard`/`telegram`), `status` (`pending`/`ok`/`rejected`/`timeout`), `reason`, `event_id`, `sent_at`, `acked_at` |
| `vision_events` | `event_id`, `source`, `ppe`, `bright_ratio`, `latency_ms`, `img`, `error`, `ts` |
| `gate_events` | `event_id`, `source`, `result`, `reason`, `latency_ms`, `img` (lấy từ `vision_events` theo `event_id`), `ts` |

Seed khi khởi động:

- `points` cho `khuA` (“Khu A”), `khuB` (“Khu B”), `cong` (“Cổng”); config mặc định `cfg_ver = 1`.
- `devices` cho `node01`, `cam01`.

### 9.2 Xử lý MQTT

Subscribe `hazmat/#`. Khi kết nối (cả lần đầu và kết nối lại), publish config mong muốn (retained) cho `khuA`, `khuB`. Node tự bỏ qua nếu `cfg_ver` không đổi.

Route theo topic:

| Topic (`type`) | Xử lý |
| --- | --- |
| `cmd`, `config`, `cam01/cmd` | **Bỏ qua** (do server hoặc node publish; tránh tự xử lý bản tin của mình) |
| `status` | Chuỗi thuần, không parse JSON. Cập nhật `devices`, emit `device_status`, tạo alert `device_offline`/`device_online` |
| `info` | Cập nhật `devices.info` |
| `telemetry` | Insert, cập nhật `points.last`, `last_at`, `stale = false`, emit `telemetry` |
| `state` | Cập nhật `points.state`, emit `state` |
| `alert` | Upsert theo `alert_id` (QoS 1 có thể trùng), emit `alert`, gửi Telegram theo 9.4 |
| `ack` | Cập nhật `commands`, emit `cmd_status` |
| `vision` | Insert `vision_events`, emit `vision` |
| `gate` | Insert `gate_events` (kèm `img` nếu `vision` đã tới; server xử lý bản tin MQTT lần lượt theo thứ tự đến nên `vision` luôn lưu xong trước `gate` cùng `event_id`), emit `gate`. `denied` thì tạo alert `ppe_violation` (no_ppe), `entry_blocked` (zone_unsafe) hoặc `gate_error`, gửi Telegram kèm ảnh nếu có |

- Payload JSON hỏng → log, bỏ qua, không làm sập server.
- Bộ giám sát (mỗi 5 s): khu nào có node online nhưng không có telemetry quá 3 × `interval_ms` → `stale = true`, alert `data_stale`.
- Lệnh: `sendCommand(zone, action, value, duration_s, source)` dùng chung cho REST và Telegram. Hàm này lưu `pending`, publish, chờ ack theo `cmd_id`; quá `ACK_TIMEOUT_MS` → `timeout`. Node offline thì từ chối ngay (`device_offline`), không gửi.
- Config: validate giống firmware, tăng `cfg_ver`, lưu DB, publish retained. Dashboard coi config là "đã áp dụng" khi `points.state.cfg_ver == points.config.cfg_ver`.

### 9.3 REST API

| Method | Đường dẫn | Mô tả |
| --- | --- | --- |
| GET | `/api/health` | Trạng thái kết nối MQTT, MongoDB, uptime server |
| GET | `/api/points` | Điểm đo + `state` + `last` + `config` + `stale` |
| GET | `/api/devices` | Trạng thái thiết bị + `info` |
| GET | `/api/telemetry?zone=khuA&from=&to=&limit=500` | Lịch sử số đo |
| GET | `/api/alerts?limit=50&severity=` | Lịch sử sự cố |
| POST | `/api/alerts/:alert_id/ack` | Xác nhận đã biết |
| GET | `/api/gate?limit=20` | Lịch sử kiểm tra cổng (kèm ảnh) |
| POST | `/api/points/:zone/config` | Body là object config (không có `cfg_ver`); validate; tăng `cfg_ver`; lưu; publish retained |
| POST | `/api/cmd` | Body `{zone, action, value?, duration_s?}`, `zone` ∈ `khuA`, `khuB`, `cong`, `sys`. Trả về khi có ack hoặc timeout |
| POST | `/api/vision/test` | Chụp hiệu chỉnh: publish thẳng tới `cam01/cmd` với `event_id: "t-…"`, `source: "calibration"`; node bỏ qua |
| GET | `/api/export/telemetry.csv?zone=&from=&to=` | Xuất CSV |
| POST | `/api/login`, `/api/logout` | Đăng nhập bằng `ADMIN_PASSWORD`, cookie ký bằng `SESSION_SECRET` |

- Mọi `POST` (trừ login) yêu cầu đã đăng nhập. `GET` và Socket.IO chỉ đọc, không cần đăng nhập.
- Lỗi trả JSON `{error: "..."}` với mã HTTP phù hợp (400 sai dữ liệu, 401 chưa đăng nhập, 409 thiết bị offline, 504 timeout ack).

### 9.4 Telegram

- Chỉ nhận lệnh từ chat id trong `TELEGRAM_CHAT_IDS`; chat khác thì bỏ qua.
- Lệnh:
  - `/status`: tóm tắt t, h, gas, mức, quạt (lý do) từng khu + online/offline.
  - `/fan <khuA|khuB> <on|off> [phút]`
  - `/auto <khuA|khuB>`
  - `/silence [phút]`
  - `/check`: kiểm tra cổng.
  - `/pir <on|off>`: bật/tắt tự kiểm tra khi có người tới cổng.
  - `/alerts`: 5 sự cố gần nhất.
- Lệnh đi qua `sendCommand` (`source: "telegram"`), trả lời bằng kết quả ack, lý do từ chối hoặc timeout (tiếng Việt).
- Chính sách gửi cảnh báo:

| Mức | Gửi |
| --- | --- |
| critical | Gửi ngay, kèm nút "Đã biết" (gọi ack alert) và nút "Tắt tiếng còi" nếu là `gas_alarm` |
| warning | Gửi; cùng `zone` + `type` tối đa 1 tin / 60 s |
| info | Chỉ `gas_clear`, `device_online`: gửi im lặng (`disable_notification`) |

- Ví dụ: `🔴 Khu A: gas 1912 vượt ngưỡng báo động 1800. Quạt và còi đã bật.`
- (Mở rộng) Nhắc lại `gas_alarm` mỗi 5 phút nếu chưa ai bấm "Đã biết" và chưa về bình thường.

## 10. Dashboard (server/public)

HTML/CSS/JS thuần + Chart.js + Socket.IO client, giao diện tiếng Việt, dùng được trên điện thoại. Mọi trạng thái hiển thị lấy từ `state`; khi kết nối lại Socket.IO thì tải lại `/api/points`.

- **Thanh trạng thái:** kết nối tới server, node01, cam01 (online/offline, IP, firmware).
- **Thẻ điểm đo** (Khu A, Khu B):
  - Nhiệt độ, độ ẩm, `gas_raw`.
  - Nhãn mức: `Bình thường` xanh / `Cảnh báo` vàng / `Báo động` đỏ / `Đang làm nóng` xám / `Lỗi cảm biến` tím.
  - Quạt kèm lý do ("Bật do báo động", "Bật tay – còn 9 phút", "Thông gió sau báo động").
  - Thời điểm cập nhật cuối.
  - Node offline hoặc `stale` thì làm mờ thẻ và ghi "Dữ liệu cũ".
- **Biểu đồ realtime** mỗi khu: `gas_raw` (vẽ thêm 2 đường ngưỡng warn/alarm) và nhiệt độ, giữ 10 phút gần nhất; tải lịch sử từ API khi mở trang.
- **Điều khiển mỗi khu:** bật/tắt quạt (chọn thời lượng), về AUTO.
  - Sau khi bấm hiện `Đang gửi…` → `Đã thực hiện` / `Bị từ chối: <lý do tiếng Việt>` / `Không phản hồi`.
  - Nút bị vô hiệu khi node offline.
- **Còi:** khi có báo động, hiện banner đỏ toàn trang với nút `Tắt tiếng còi`, kèm số giây silence còn lại.
- **Cấu hình mỗi khu:** form `gas_warn`, `gas_alarm`, `gas_hyst`, `t_max`, `h_max` (0 = tắt), `interval_ms`, `purge_s`; dưới tên khu hiện hồ sơ (Chất dễ cháy / Chất kỵ ẩm); số đo vượt ngưỡng có chữ "(cao)"; nút Lưu; nhãn `Đã áp dụng (v4)` hoặc `Chờ thiết bị áp dụng (v5)`.
- **Cổng:** trạng thái hiện tại, dòng `Cửa: đã khóa/MỞ KHÓA · Kho: an toàn / chưa an toàn (Khu A)` (đỏ khi chưa an toàn) kèm nút `Thử mở khóa`, dòng `Tự kiểm tra khi có người: bật/tắt/đang khởi động · đang có người` kèm nút bật/tắt, nút `Kiểm tra cổng`, kết quả gần nhất kèm ảnh, lịch sử lượt kiểm tra. Nút `Chụp hiệu chỉnh` (gọi `/api/vision/test`) để chỉnh ngưỡng.
- **Bảng sự cố:** mức, thời gian, nút `Xác nhận`; lọc theo mức; nút tải CSV.
- **Đăng nhập:** chưa đăng nhập thì chỉ xem; các nút điều khiển và cấu hình yêu cầu đăng nhập.

## 11. Mạng và Mosquitto

**Mạng:** dùng một router hoặc hotspot riêng, băng tần 2,4 GHz. Không cần IP cố định: node01 tự dò broker (server trả lời UDP cổng 47883), dịch vụ vision tự dò cam01 (`CAM_HOST=auto`, cam01 trả lời UDP cổng 47884). Cách này dùng broadcast vì nhiều router chặn multicast, nên mDNS (`.local`) không tin cậy.

**Mosquitto** (`broker/mosquitto.conf`): `listener 1883 0.0.0.0`.

- Giai đoạn phát triển: `allow_anonymous true`.
- Giai đoạn cuối (bắt buộc trước khi chạy kiểm thử): `allow_anonymous false`, `password_file`, `acl_file`, mỗi client một tài khoản.

```
user node01
topic write hazmat/+/node01/telemetry
topic write hazmat/+/node01/state
topic write hazmat/+/node01/alert
topic write hazmat/+/node01/ack
topic write hazmat/cong/node01/gate
topic write hazmat/sys/node01/#
topic write hazmat/cong/cam01/cmd
topic read  hazmat/+/node01/cmd
topic read  hazmat/+/node01/config
topic read  hazmat/cong/cam01/vision
topic read  hazmat/sys/cam01/status

user vision
topic read  hazmat/cong/cam01/cmd
topic write hazmat/cong/cam01/vision
topic write hazmat/sys/cam01/status

user server
topic readwrite hazmat/#
```

## 12. Công cụ giả lập (tools/sim_node.js)

Để phát triển server/dashboard khi chưa có phần cứng. Sim phải tuân thủ đúng hợp đồng ở mục 5 và logic ở mục 6.4–6.8.

- Giả lập node01:
  - Telemetry 2 khu mỗi `interval_ms` (giá trị ngẫu nhiên quanh mức nền).
  - `state`, `info`, LWT.
  - Ack cho mọi lệnh ở 5.5, áp dụng `config` và báo lại `cfg_ver`.
- Lệnh bàn phím:

| Phím | Tác dụng |
| --- | --- |
| `a` / `b` | Tăng gas Khu A / Khu B lên mức báo động trong 20 s |
| `w` | Tăng gas Khu A lên mức cảnh báo trong 20 s |
| `t` | Nhiệt độ Khu A lên 45 °C trong 20 s |
| `f` | Bật/tắt lỗi MQ-2 Khu B |
| `d` | Bật/tắt lỗi DHT11 Khu A |
| `p` | Giả lập bấm nút cổng |
| `m` | Có người đi tới cổng trong 4 s (chân OUT của HC-SR501 lên cao) |
| `o` | Ngắt kết nối không sạch (để broker phát LWT) rồi kết nối lại sau 15 s |
| `c` | Bật/tắt camera (khi sim đóng vai vision) |
| `g` / `n` | Lần chụp kế tiếp có / không phản quang (khi sim đóng vai vision) |

- Tùy chọn `--no-vision`: sim tự đóng vai dịch vụ vision (kết quả ngẫu nhiên 70 % có phản quang, `img: null` nên dashboard không có ảnh, publish `hazmat/sys/cam01/status`).
- Tùy chọn `--warmup <giây>`: rút ngắn thời gian làm nóng khi phát triển (mặc định 60). `--url`, `--user`, `--pass` hoặc biến môi trường `MQTT_URL`, `MQTT_USER`, `MQTT_PASS`.
- Sim lưu số lần khởi động và config đã áp dụng vào `tools/.sim_state.json` (đóng vai NVS).
- Tùy chọn `--vision-only`: không giả lập node01, chỉ đóng vai vision. Dùng khi test node01 thật mà chưa có camera.

## 13. Yêu cầu phi chức năng và kiểm thử

### 13.1 Chỉ tiêu

| Mã | Yêu cầu | Chỉ tiêu | Kiểm ở |
| --- | --- | --- | --- |
| NFR-1 | Phản ứng tại chỗ | Gas vượt ngưỡng (theo log) → relay bật ≤ 500 ms; xịt gas → quạt bật ≤ 2 s | KB2 |
| NFR-2 | Cảnh báo từ xa | Alert → dashboard ≤ 1 s; → Telegram ≤ 5 s | KB2 |
| NFR-3 | Điều khiển | Ack trung bình ≤ 1 s, tối đa ≤ 3 s | KB3 |
| NFR-4 | Phát hiện mất kết nối | node01, cam01 offline hiện trên dashboard ≤ 10 s | KB1 |
| NFR-5 | Toàn vẹn dữ liệu | Mất gói telemetry ≤ 1 % (đếm theo `seq`); không mất alert khi mất mạng ngắn | KB1, KB3 |
| NFR-6 | Tự chủ khi mất mạng | Logic an toàn chạy bình thường khi mất Wi-Fi/broker/server | KB3 |
| NFR-7 | Kiểm tra cổng | Nút → đèn kết quả ≤ 2 s; đúng ≥ 85 % ở phòng sáng | KB4 |
| NFR-8 | An toàn khi hỏng | Lỗi cảm biến được phát hiện ≤ 6 s và quạt khu đó bật | KB5 |
| NFR-9 | Ổn định | Chạy 2 giờ không reset, heap không giảm liên tục | KB6 |

### 13.2 Kịch bản

| # | Kịch bản | Đạt khi |
| --- | --- | --- |
| KB1 | Giám sát đa điểm 30 phút | Mất gói ≤ 1 %. Rút nguồn node01 → dashboard báo offline ≤ 10 s và có tin Telegram; cắm lại → online, `info.reset_reason` đúng. Tắt cam01 → offline ≤ 10 s |
| KB2 | Xịt gas vào MQ-2 Khu A | Quạt A + còi ≤ 2 s; Telegram ≤ 5 s; Khu B không đổi. Bấm `Tắt tiếng còi` → còi tắt, quạt A vẫn chạy. Hết gas → `gas_clear`, quạt chạy thêm `purge_s` rồi tắt |
| KB2b | Hà hơi vào DHT11 Khu B (độ ẩm > 70 %) | `humid_high`, quạt B bật, không có còi; Khu A không đổi. Độ ẩm xuống < 67 % → `humid_clear`, quạt B tắt |
| KB3 | Điều khiển và cấu hình từ xa | Ack ≤ 3 s. `fan off` khi ALARM bị từ chối. Ghi đè tay hết hạn tự về AUTO. Đổi ngưỡng → dashboard hiện "Đã áp dụng"; reset node01 → ngưỡng vẫn còn. Ngắt Wi-Fi rồi xịt gas → quạt vẫn tự bật; có mạng lại → alert được gửi bù (`queued: true`) |
| KB4 | Kiểm tra cổng | Kết quả ≤ 2 s; đúng ≥ 85 % (≥ 60 lần thử: 3 mức sáng × có/không phản quang × 10). Vi phạm → LED đỏ, còi, ảnh trên dashboard và Telegram (1 tin). Kiểm tra từ dashboard/Telegram cho cùng phản ứng ở đèn. Tắt camera → từ chối ngay với lý do lỗi camera. Xịt gas Khu A rồi mặc áo phản quang đi tới → cửa không mở, lý do "Kho chưa an toàn (Khu A)", có tin Telegram; hết thông gió → đi tới lại thì cửa mở 5 s. Đi tới cổng → tự kiểm tra 1 lần (nguồn "cảm biến"); đứng yên trước cổng không bị kiểm tra lặp; tắt tự kiểm tra trên dashboard → đi tới không kích |
| KB5 | Lỗi cảm biến | Rút dây A0 MQ-2 Khu B → `sensor_error` ≤ 6 s, quạt B bật, thẻ hiện "Lỗi cảm biến"; cắm lại → `sensor_ok`, làm nóng rồi về bình thường. Rút DHT11 → `t`, `h` = null, `sensor_error` |
| KB6 | Chạy liên tục 2 giờ (dùng sim kích gas định kỳ) | Không reset (`boot` không tăng), heap trong `info` ổn định |

Ghi số liệu:

- Độ trễ mỗi loại đo 20 lần (min / trung bình / max), lấy từ log Serial và `ts` server.
- Ma trận nhầm lẫn của camera.

### 13.3 Hiệu chỉnh ngưỡng gas (trước KB2)

1. Cấp điện MQ-2 đủ lâu (lần đầu 24 h), đặt mạch ở chỗ không khí sạch.
2. Ghi `gas_raw` 5 phút, lấy trung bình B.
3. Đặt `gas_warn ≈ B + 300`, `gas_alarm ≈ B + 700`, `gas_hyst = 150`.
4. Thử bằng bật lửa gas (xả gas, **không đánh lửa**) cách MQ-2 khoảng 10 cm, chỉnh lại cho WARN/ALARM xảy ra đúng ý.
5. Ghi B và ngưỡng cuối vào báo cáo.

## 14. Thứ tự triển khai đề xuất cho Claude Code

| Bước | Nội dung | Xong khi |
| --- | --- | --- |
| 1 | Khung repo, `.env.example`, `config.example.h`, `broker/mosquitto.conf`, README chạy từng phần | Chạy được Mosquitto + MongoDB theo README |
| 2 | `tools/sim_node.js` theo mục 5 và 6.4–6.8 | `mosquitto_sub -t 'hazmat/#' -v` thấy đủ các loại bản tin |
| 3 | Server: MQTT + MongoDB, models, seed, route topic, `sendCommand`, giám sát offline/stale, REST, Socket.IO | Gọi API bằng curl điều khiển được sim, nhận ack |
| 4 | Dashboard | Chạy KB2, KB3 với sim trên dashboard |
| 5 | Telegram bot | Nhận cảnh báo, điều khiển được sim từ điện thoại |
| 6a | Firmware: cảm biến, telemetry, LWT, `info`, `state` | Dashboard hiện số đo thật |
| 6b | `lib/logic`: máy trạng thái gas, bảng quạt, phân xử còi + unit test native | `pio test -e native` qua hết |
| 6c | cmd/ack, config/NVS, đệm alert, watchdog | Đạt KB3 trên phần cứng |
| 6d | Máy trạng thái cổng | Đạt luồng cổng với `sim_node.js --vision-only` |
| 7 | Dịch vụ vision + CLI hiệu chỉnh | Đạt KB4 |
| 8 | Bật xác thực + ACL Mosquitto, chạy lại toàn bộ | Mọi client kết nối bằng tài khoản riêng |
| 9 | Chạy KB1–KB6, đo số liệu, sửa lỗi | Bảng số liệu cho báo cáo |

## 15. Quy ước

- Code và tên biến bằng tiếng Anh; giao diện, tin nhắn Telegram và log cho người dùng bằng tiếng Việt.
- Không commit mật khẩu Wi-Fi, token Telegram, mật khẩu MQTT: dùng `.env`, `config.h`, `broker/passwd` trong `.gitignore`.
- Mọi thay đổi chân cắm, topic, trường JSON hoặc bảng logic phải cập nhật file này trước rồi mới sửa code. Tăng phiên bản SPEC ở đầu file.
- Firmware có `FW_VERSION` theo dạng `MAJOR.MINOR.PATCH`, báo trong `info`.
