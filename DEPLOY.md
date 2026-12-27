# Hướng dẫn triển khai: Hệ thống IoT giám sát kho hóa chất

Tài liệu này hướng dẫn dựng lại toàn bộ hệ thống từ mã nguồn trên một máy tính cá nhân và hai bo mạch ESP32. Hệ thống không cần máy chủ trên Internet: broker, server, cơ sở dữ liệu và dịch vụ xử lý ảnh đều chạy trên cùng một máy tính trong mạng Wi-Fi nội bộ.

Có hai cách chạy:

- **Cách A – bộ giả lập:** chạy toàn bộ phần mềm mà không cần mạch, khoảng 10 phút. Nên làm trước để kiểm tra máy đã cài đúng.
- **Cách B – mạch thật:** nạp firmware cho ESP32 (node01) và ESP32-CAM (cam01), rồi chạy cùng phần mềm trên máy tính.

Giải nén gói mã nguồn, mở dòng lệnh ở thư mục gốc (thư mục chứa file này). Mọi lệnh bên dưới bắt đầu từ thư mục đó.

## 1. Các thành phần

| Thành phần | Thư mục | Chạy trên | Cổng |
| --- | --- | --- | --- |
| Broker MQTT (Mosquitto) | `broker/` | Máy tính | TCP 1883 |
| Server, dashboard, bot Telegram (Node.js) | `server/` | Máy tính | HTTP 3000; UDP 47883 (trả lời dò broker) |
| Cơ sở dữ liệu MongoDB | | Máy tính | 27017 |
| Dịch vụ xử lý ảnh (Python, OpenCV) | `vision/` | Máy tính | |
| Firmware node01: 2 khu đo và cổng | `firmware/node01/` | ESP32 DevKitC | |
| Firmware cam01: chụp ảnh qua HTTP | `firmware/cam01/` | ESP32-CAM (AI-Thinker, OV3660) | HTTP 80; UDP 47884 (trả lời dò camera) |
| Firmware kiểm tra phần cứng | `firmware/hwtest/` | ESP32 DevKitC | |
| Bộ giả lập và công cụ đo | `tools/` | Máy tính | |
| Hợp đồng MQTT dùng chung | `shared/contract.js` | Server và bộ giả lập dùng chung | |
| Đặc tả hệ thống | `docs/` | Tài liệu, không cần để chạy | |

Giữ nguyên cấu trúc thư mục: server và bộ giả lập đọc `shared/contract.js` theo đường dẫn tương đối.

Đặc tả đầy đủ (chân cắm, chủ đề MQTT, nội dung bản tin, ngưỡng, API) nằm trong [docs/SPEC-he-thong-IoT-kho-hoa-chat.md](docs/SPEC-he-thong-IoT-kho-hoa-chat.md). Chú thích dạng "SPEC 6.5" trong mã nguồn chỉ tới mục tương ứng của file này.

## 2. Phần mềm cần cài

| Phần mềm | Phiên bản | Ghi chú |
| --- | --- | --- |
| Node.js | 18 trở lên | Kèm `npm` |
| Mosquitto | 2.x | Cần cả lệnh `mosquitto_sub`, `mosquitto_pub` để xem bản tin |
| MongoDB Community | 6 trở lên | Chạy dạng dịch vụ ở cổng mặc định 27017 |
| Python | 3.10 trở lên | Chỉ cần cho dịch vụ xử lý ảnh |
| PlatformIO | Core 6 trở lên | Chỉ cần khi nạp firmware: `pip install platformio` hoặc extension PlatformIO cho VS Code |

Cài trên macOS bằng Homebrew:

```sh
brew install node mosquitto mongodb/brew/mongodb-community python
brew services start mongodb-community
pip3 install platformio
```

Trên Windows: cài Node.js, Mosquitto, MongoDB Community và Python bằng bộ cài trên trang chủ của từng phần mềm, rồi thêm thư mục cài Mosquitto vào `PATH`. Các lệnh dưới đây giữ nguyên, trừ lệnh kích hoạt môi trường Python (xem mục 4.4).

Kiểm tra nhanh:

```sh
node -v && mosquitto -h | head -1 && mongosh --eval "db.runCommand({ping:1})" --quiet && python3 --version
```

## 3. Cách A: chạy bằng bộ giả lập (không cần mạch)

Mở 3 cửa sổ dòng lệnh, tất cả bắt đầu ở thư mục gốc của dự án.

**Cửa sổ 1, broker:**

```sh
mosquitto -c broker/mosquitto.dev.conf
```

**Cửa sổ 2, server và dashboard:**

```sh
cd server
cp .env.example .env
npm install
npm start
```

Trong `.env`, có thể để trống `ADMIN_PASSWORD` khi chạy thử: dashboard sẽ không hỏi mật khẩu. Các biến khác giữ mặc định. Lần chạy đầu, server tự tạo 2 khu và cấu hình mặc định trong cơ sở dữ liệu `hazmat`.

**Cửa sổ 3, bộ giả lập:**

```sh
cd tools
npm install
npm test                                   # 18 ca kiểm thử logic, phải đạt 18/18
node sim_node.js --no-vision --warmup 5    # giả lập node01 và dịch vụ ảnh, làm nóng 5 s
```

Mở `http://localhost:3000`. Trong cửa sổ bộ giả lập, nhấn `h` để xem phím tắt.

**Đạt khi:**

- Dashboard có chấm xanh cho server, node01, camera. Sau 5 s, hai khu hiện "Bình thường".
- Nhấn `p` (bấm nút cổng): dashboard ghi một lượt kiểm tra cổng.
- Nhấn `a` (xịt gas Khu A): Khu A chuyển sang báo động, quạt A bật, còn Khu B không đổi. Nhấn `p` lần nữa: cổng từ chối với lý do kho chưa an toàn.
- Trên dashboard bấm bật quạt Khu B: lệnh hiện trạng thái đã xác nhận.

## 4. Cách B: chạy với mạch thật

### 4.1 Mạng

- Máy tính, ESP32 và ESP32-CAM phải cùng một mạng **Wi-Fi 2,4 GHz**. ESP32 không vào được mạng 5 GHz. Nếu dùng điểm phát từ iPhone, bật "Tối đa hóa tương thích".
- Tường lửa của máy tính phải cho phép kết nối đến cổng TCP 1883 (MQTT), TCP 3000 (dashboard) và UDP 47883. Trên macOS, chọn **Cho phép** khi hệ thống hỏi lúc chạy Mosquitto và Node.js lần đầu.
- Không cần sửa địa chỉ IP trong code. node01 tự tìm broker bằng gói UDP gửi tới mọi máy trong mạng (cổng 47883); dịch vụ ảnh tự tìm camera theo cách tương tự (cổng 47884). Máy tính đổi địa chỉ IP thì không phải nạp lại firmware. Đổi sang Wi-Fi khác tên hoặc mật khẩu thì phải sửa `WIFI_SSID`, `WIFI_PASS` trong `config.h` và `wifi_config.h` rồi nạp lại cả hai bo.

### 4.2 Nạp firmware node01

Đấu dây theo [đặc tả](docs/SPEC-he-thong-IoT-kho-hoa-chat.md): danh sách linh kiện ở mục 4.1, chân GPIO ở mục 4.2, lưu ý đấu nối ở mục 4.3. Trước khi cấp điện, kiểm tra:

- DHT11 lấy điện từ thanh 3,3 V, không phải 5 V.
- Chân A0 của mỗi MQ-2 qua cầu chia áp 10 kΩ / 20 kΩ rồi mới vào ESP32.
- Jumper của relay đặt ở H.
- ESP32 và mạch nguồn MB102 chung GND. Không nối 5 V vào chân VIN khi ESP32 đang cắm USB.

```sh
cd firmware/node01
cp include/config.example.h include/config.h
```

Trong `include/config.h`, điền `WIFI_SSID` và `WIFI_PASS`. Giữ `MQTT_HOST "auto"`. Các ngưỡng mặc định của hai khu cũng nằm trong file này. Sau đó:

```sh
pio test -e native            # 20 ca kiểm thử logic chạy trên máy tính, phải đạt 20/20
pio run -t upload             # nạp vào ESP32 qua cáp USB có truyền dữ liệu
pio device monitor -b 115200  # xem log, thoát bằng Ctrl+C
```

Nếu lệnh nạp dừng ở `Connecting...`, nhấn giữ nút **BOOT** trên ESP32 cho tới khi hiện `Writing...`.

Muốn kiểm tra từng khối phần cứng mà không cần Wi-Fi, nạp `firmware/hwtest` (`cd firmware/hwtest && pio run -t upload`), mở `pio device monitor` rồi gõ `r`, `g`, `b` (đèn đỏ, đèn xanh, còi), `1`, `2` (relay), `0` (tắt hết). Kiểm tra xong thì nạp lại `firmware/node01`.

### 4.3 Nạp firmware cam01

```sh
cd firmware/cam01
cp include/wifi_config.example.h include/wifi_config.h   # điền WIFI_SSID, WIFI_PASS
pio run -t upload
pio device monitor
```

Cắm ESP32-CAM lên đế nạp ESP32-CAM-MB. Nếu dừng ở `Connecting...`: giữ nút **IO0** trên đế, nhấn rồi nhả **RST**, sau đó nhả IO0.

Đạt khi log có dòng `Cảm biến PID 0x3660` và `Sẵn sàng, IP …`. Sau khi nạp, camera chỉ cần một bộ sạc USB 5 V.

### 4.4 Dịch vụ xử lý ảnh

```sh
cd vision
python3 -m venv .venv
. .venv/bin/activate              # Windows: .venv\Scripts\activate
pip install -r requirements.txt
cp .env.example .env
python vision_service.py
```

Trong `vision/.env`:

- `CAM_HOST=auto` để tự tìm camera, hoặc ghi IP camera lấy từ log ở mục 4.3.
- `CAM_FRAMESIZE=5` để chụp ảnh 320 × 240 khi sóng Wi-Fi chỗ đặt camera yếu. Để trống thì chụp 640 × 480.
- `S_MAX`, `V_MIN`, `RATIO_THRESHOLD`, `ROI` là các ngưỡng lọc dải phản quang (mặc định 60, 220, 0,02 và vùng giữa ảnh).

Đạt khi log có `Camera online (…)` và dashboard hiện camera online.

### 4.5 Thứ tự khởi động khi chạy mạch thật

1. MongoDB đang chạy.
2. Broker: `mosquitto -c broker/mosquitto.dev.conf`
3. Server: `cd server && npm start`. Điền `ADMIN_PASSWORD` và `SESSION_SECRET` trong `server/.env`.
4. Dịch vụ ảnh: `cd vision && . .venv/bin/activate && python vision_service.py`
5. Cấp điện cho mạch: bật mạch nguồn MB102 trước, rồi cấp điện cho ESP32; cắm ESP32-CAM vào sạc.
6. Mở `http://localhost:3000`, chờ đủ 3 chấm xanh (server, node01, camera) và chờ 60 s để MQ-2 làm nóng.

**Không** chạy bộ giả lập `sim_node.js` cùng lúc với node01 thật, vì hai bên sẽ cùng gửi bản tin dưới tên `node01`.

### 4.6 Kiểm tra sau khi triển khai

| Thao tác | Kết quả đúng |
| --- | --- |
| Để yên 1 phút | Hai khu có nhiệt độ, độ ẩm, chỉ số khí; trạng thái "Bình thường" |
| Hà hơi vào DHT11 Khu B | Độ ẩm Khu B vượt 70 %: quạt B bật, quạt A không đổi |
| Xả gas bật lửa (không bật lửa) gần MQ-2 Khu A | Khu A báo động, quạt A bật, còi kêu; hết gas thì quạt chạy thêm 60 s rồi tắt |
| Bấm nút cổng, không mặc áo phản quang | Đèn đỏ, dashboard ghi lý do không có phản quang |
| Bấm nút cổng, mặc áo phản quang | Đèn xanh sáng 5 s |
| Bấm nút cổng khi một khu đang báo động | Từ chối ngay, không chụp ảnh |
| Dashboard: bật quạt Khu A | Lệnh chuyển sang đã xác nhận trong khoảng 1 s |

Xem mọi bản tin đi qua broker: `mosquitto_sub -t 'hazmat/#' -v`

## 5. Bot Telegram (tùy chọn)

1. Trong Telegram, nhắn `@BotFather` lệnh `/newbot` để tạo bot và nhận token.
2. Điền token vào `TELEGRAM_TOKEN` trong `server/.env`, chạy lại server.
3. Nhắn `/start` cho bot. Bot trả lại chat id của bạn; điền vào `TELEGRAM_CHAT_IDS` (nhiều id cách nhau bằng dấu phẩy), chạy lại server. Bot chỉ nhận lệnh từ các chat id này.

Lệnh của bot: `/status`, `/fan khuA on [phút]`, `/fan khuA off`, `/auto khuA`, `/silence [phút]`, `/check`, `/pir on|off`, `/alerts`.

## 6. Bật tài khoản cho broker (tùy chọn)

Cấu hình `broker/mosquitto.dev.conf` cho phép kết nối không cần tài khoản, chỉ nên dùng trong mạng riêng. Để bắt buộc tài khoản và giới hạn chủ đề từng thiết bị được đọc, ghi:

```sh
sh broker/create_users.sh            # tạo tài khoản node01, vision, server
mosquitto -c broker/mosquitto.conf   # dùng file phân quyền broker/acl
```

Sau đó điền tài khoản tương ứng vào `MQTT_USER`, `MQTT_PASS` trong `firmware/node01/include/config.h`, `server/.env` và `vision/.env`, rồi nạp lại node01. Phần phân quyền này đã cấu hình nhưng chưa được kiểm thử đầy đủ trên mạch.

## 7. File cấu hình phải tự tạo

Gói mã nguồn không chứa mật khẩu Wi-Fi, mật khẩu quản trị hay token, cũng không chứa thư viện: `npm install`, `pip install` và `pio run` sẽ tự tải về. Tạo các file sau từ file mẫu cùng thư mục:

| File cần tạo | Tạo từ | Điền |
| --- | --- | --- |
| `server/.env` | `server/.env.example` | `ADMIN_PASSWORD`, `SESSION_SECRET`; tùy chọn `TELEGRAM_TOKEN`, `TELEGRAM_CHAT_IDS` |
| `vision/.env` | `vision/.env.example` | Thường giữ mặc định |
| `firmware/node01/include/config.h` | `config.example.h` | `WIFI_SSID`, `WIFI_PASS` |
| `firmware/cam01/include/wifi_config.h` | `wifi_config.example.h` | `WIFI_SSID`, `WIFI_PASS` |
| `broker/passwd` | `sh broker/create_users.sh` | Chỉ khi bật tài khoản (mục 6) |

## 8. Lỗi thường gặp

| Hiện tượng | Cách xử lý |
| --- | --- |
| Mosquitto báo cổng 1883 đã dùng | Một chương trình khác đang chiếm cổng, ví dụ RabbitMQ hoặc một Mosquitto chạy dạng dịch vụ. Tắt chương trình đó (`brew services stop mosquitto`, `brew services stop rabbitmq`) |
| Server báo không kết nối được MongoDB | Khởi động MongoDB (`brew services start mongodb-community`) hoặc sửa `MONGO_URL` trong `server/.env` |
| Dashboard hiện node01 offline | Kiểm tra ESP32 cùng mạng 2,4 GHz với máy tính và tường lửa cho phép UDP 47883, TCP 1883. Xem log bằng `pio device monitor` |
| Camera offline hoặc ảnh tải lâu | Đặt camera gần bộ phát Wi-Fi hơn; đặt `CAM_FRAMESIZE=5` trong `vision/.env` |
| Cổng luôn báo không có phản quang | Chạy `python ppe_detect.py samples/*.jpg --save out/` trong `vision/` với ảnh mẫu để chỉnh `S_MAX`, `V_MIN`, `RATIO_THRESHOLD`; tránh để tường trắng trong khung hình |
| Một khu báo lỗi MQ-2 | Dây AO của MQ-2 khu đó bị tuột: chỉ số khí dưới 20 trong 5 s là báo lỗi |
| Quạt quay mãi không tắt | Jumper chọn mức trên relay đang ở L, chuyển sang H |
| Mở Serial Monitor thì ESP32 khởi động lại | Bình thường; không mở Serial Monitor trong lúc trình diễn |
