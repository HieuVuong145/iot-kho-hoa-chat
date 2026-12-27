# Hệ thống IoT giám sát kho hóa chất

Đồ án môn IoT: 2 khu đo nhiệt độ, độ ẩm, gas; ESP32 tự bật quạt và còi khi có gas; điều khiển từ dashboard và Telegram; kiểm tra người vào cổng bằng ESP32-CAM.

Đặc tả đầy đủ: [docs/SPEC-he-thong-IoT-kho-hoa-chat.md](docs/SPEC-he-thong-IoT-kho-hoa-chat.md). Mọi thay đổi chân cắm, topic, JSON phải sửa SPEC trước.

**Triển khai từ đầu (cài đặt, cấu hình, nạp firmware, thứ tự chạy, kiểm tra):** [DEPLOY.md](DEPLOY.md).

**Viết báo cáo và slide:** [bao-cao/](bao-cao/README.md): khung báo cáo, khung slide, số liệu đã đo.

## Tiến độ

| Bước | Phần | Trạng thái |
| --- | --- | --- |
| 1 | Khung repo, cấu hình mẫu, broker | Xong |
| 2 | Giả lập node01 + vision (`tools/`) | Xong |
| 3 | Server Node.js (`server/`) | Xong, đã chạy với sim |
| 4 | Dashboard (`server/public/`) | Xong, đã chạy với sim |
| 5 | Telegram bot | Xong, chưa thử với bot thật |
| 6 | Firmware node01 (cả HC-SR501, cửa báo bằng đèn xanh/servo tùy chọn, liên động an toàn, tự dò broker) | 20 test logic đạt; mạch đầy đủ đã chạy với MQTT (16/12) |
| 7a | Firmware camera (`firmware/cam01`, từ CameraWebServer) | Đã nạp, chụp được ảnh (1,2–1,6 s) |
| 7 | Dịch vụ vision (`vision/`) | Xong, đã thử với camera giả; chưa hiệu chỉnh với ESP32-CAM thật |
| 8 | Xác thực + ACL Mosquitto | Cấu hình sẵn, chưa chạy thử |
| 9a | Lắp và thử từng khối với `firmware/hwtest` (board DevKitC 38 chân) | Đèn, nút, còi, DHT, MQ-2, PIR đạt; relay nhận lệnh, còn nối quạt |
| 9 | Kiểm thử trên phần cứng (KB1–KB6, SPEC 13) | Chưa |

## Cần cài

- Node.js 18+ và Mosquitto (`brew install mosquitto`)
- MongoDB (`brew services start mongodb-community`)
- PlatformIO (`pip install platformio` hoặc extension PlatformIO cho VS Code)
- Python 3.10+

## 1. Chạy broker

Chạy từ thư mục gốc repo:

```sh
mosquitto -c broker/mosquitto.dev.conf      # phát triển: không cần tài khoản
```

Giai đoạn cuối, bật tài khoản và ACL:

```sh
sh broker/create_users.sh                   # tạo tài khoản node01, vision, server
mosquitto -c broker/mosquitto.conf
```

Nếu cổng 1883 đã bị chương trình khác chiếm (ví dụ RabbitMQ có plugin MQTT: `brew services stop rabbitmq`), hãy tắt chương trình đó trước khi demo. Muốn tạm thời đổi cổng thì sửa `listener` trong file conf và dùng `--url mqtt://localhost:<cổng>` cho sim.

Xem toàn bộ bản tin:

```sh
mosquitto_sub -t 'hazmat/#' -v
```

## 2. Giả lập (chưa cần phần cứng)

```sh
cd tools
npm install
npm test                          # kiểm thử logic node01 (SPEC 6.4–6.7)
node sim_node.js --no-vision      # giả lập node01 + camera
```

Tùy chọn: `--warmup 5` (làm nóng MQ-2 5 s thay vì 60 s), `--url mqtt://host:port`, `--vision-only` (chỉ giả camera, dùng khi test node01 thật). Nhấn `h` để xem phím tắt: `a`/`b` xịt gas, `p` bấm nút cổng, `m` có người đi tới cổng (cảm biến chuyển động), `o` ngắt mạng, …

Gửi lệnh thử bằng tay:

```sh
mosquitto_pub -t hazmat/khuA/node01/cmd -m '{"cmd_id":"t1","action":"fan","value":"on","duration_s":60}'
mosquitto_pub -t hazmat/sys/node01/cmd  -m '{"cmd_id":"t2","action":"silence"}'
mosquitto_pub -t hazmat/cong/node01/cmd -m '{"cmd_id":"t3","action":"gate_check","source":"dashboard"}'
mosquitto_pub -t hazmat/cong/node01/cmd -m '{"cmd_id":"t4","action":"pir","value":"off"}'
```

## 3. Server + dashboard + Telegram

```sh
cd server
cp .env.example .env        # điền ADMIN_PASSWORD, SESSION_SECRET, TELEGRAM_TOKEN
npm install
npm start                   # http://localhost:3000
```

- Để trống `ADMIN_PASSWORD` thì dashboard không hỏi mật khẩu (chỉ nên dùng khi phát triển).
- Lần đầu chạy server tự tạo 2 khu và config mặc định trong MongoDB (`hazmat`).
- Telegram: tạo bot với @BotFather, dán token vào `TELEGRAM_TOKEN`, chạy server rồi nhắn `/start` cho bot. Bot trả lại chat id; dán vào `TELEGRAM_CHAT_IDS` và chạy lại server. Bot chỉ nhận lệnh từ các chat id này.
- Chạy thử toàn hệ thống không cần mạch: broker + server + `node sim_node.js --no-vision`.

## 4. Firmware node01

```sh
cd firmware/node01
cp include/config.example.h include/config.h   # điền WIFI_SSID, WIFI_PASS; MQTT_HOST để "auto"
pio test -e native          # chạy test logic trên máy
pio run -t upload           # nạp vào ESP32
pio device monitor -b 115200
```

`MQTT_HOST "auto"`: node tự tìm laptop chạy server bằng UDP broadcast (server trả lời trên cổng 47883), đổi mạng không phải nạp lại. Cũng có thể ghi IP cố định của laptop. Laptop và ESP32 phải cùng mạng 2.4 GHz.

**Kiểm tra phần cứng từng khối** (không cần Wi-Fi): nạp `firmware/hwtest` (`cd firmware/hwtest && pio run -t upload`), mở `pio device monitor`. Mỗi 2 s in một dòng DHT, MQ-2, nút, PIR; gõ `r` `g` `b` bật/tắt đèn đỏ, đèn xanh, còi; `1` `2` relay; `0` tắt hết; `d` dò chân OUT của DHT; `t` thử DHT và giải mã từng bit. Lắp xong thì nạp lại `firmware/node01`.

**Đo số liệu cho kịch bản kiểm thử (SPEC 13.2):** trong lúc làm KB1–KB6, mở thêm một terminal chạy `cd tools && node kb_monitor.js`. Script nghe mọi bản tin MQTT, in ngay mất gói, độ trễ lệnh→ACK, thời gian quạt/còi phản ứng, kết quả và độ trễ cổng, thời gian báo lỗi cảm biến, thời gian phát hiện offline, số lần khởi động và heap; Ctrl+C in bảng tổng kết để chép vào `bao-cao/SO-LIEU-DA-CO.md`. Log đầy đủ ở `tools/logs/`. Thời gian tới dashboard và Telegram vẫn phải bấm giờ tay.

Khi đã có node01 thật thì chạy sim với `--vision-only` (nếu chưa có ESP32-CAM) hoặc không chạy sim.

## 5. ESP32-CAM và dịch vụ vision

```sh
cd firmware/cam01
cp include/wifi_config.example.h include/wifi_config.h   # điền Wi-Fi 2.4 GHz
pio run -t upload           # cắm đế ESP32-CAM-MB
pio device monitor          # lấy IP ở dòng "CAM_HOST=…"

cd ../../vision
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # điền CAM_HOST = IP vừa lấy
python vision_service.py
```

Hiệu chỉnh ngưỡng: chụp khoảng 10 ảnh có áo phản quang (đặt tên chứa `ppe`) và 10 ảnh không có (tên chứa `noppe`) vào `vision/samples/`, rồi chạy:

```sh
python ppe_detect.py samples/*.jpg --save out/
python ppe_detect.py samples/*.jpg --s-max 50 --v-min 230 --save out/   # thử ngưỡng khác
```

Lệnh in độ chính xác và ma trận nhầm lẫn; chọn bộ ngưỡng tốt nhất rồi ghi vào `vision/.env`. Nút "Chụp hiệu chỉnh" trên dashboard chụp một ảnh và hiện tỉ lệ sáng để chỉnh nhanh tại chỗ.

## Bí mật

Không commit `.env`, `firmware/node01/include/config.h`, `broker/passwd`. Sao chép từ các file `*.example*` rồi điền giá trị thật.
