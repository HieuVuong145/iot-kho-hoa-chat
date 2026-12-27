# Hệ thống IoT giám sát kho hóa chất

Đồ án môn IoT và Ứng dụng. Mô hình kho gồm 2 khu chứa và một cổng ra vào:

- Mỗi khu đo nhiệt độ, độ ẩm (DHT11) và khí gas (MQ-2). ESP32 tự bật quạt và còi khi vượt ngưỡng, kể cả khi mất mạng.
- Cổng chụp ảnh người vào bằng ESP32-CAM, kiểm tra áo phản quang bằng OpenCV, và không mở khi kho đang có gas.
- Theo dõi và điều khiển từ xa qua dashboard web và bot Telegram.

## Tài liệu

| File | Nội dung |
| --- | --- |
| [DEPLOY.md](DEPLOY.md) | Triển khai từ đầu: cài đặt, cấu hình, nạp firmware, thứ tự khởi động, kiểm tra, lỗi thường gặp |
| [docs/SPEC-he-thong-IoT-kho-hoa-chat.md](docs/SPEC-he-thong-IoT-kho-hoa-chat.md) | Đặc tả toàn hệ thống: chân cắm, đấu nối, chủ đề MQTT, định dạng JSON, logic điều khiển, API |

Chú thích dạng "SPEC 6.5" trong mã nguồn chỉ tới mục tương ứng của file đặc tả. Mục 13 của đặc tả ghi các chỉ tiêu và kịch bản đặt ra lúc thiết kế; kết quả đã đo nằm trong báo cáo.

## Cấu trúc mã nguồn

| Thư mục | Nội dung |
| --- | --- |
| `firmware/node01/` | ESP32: 2 khu đo, quạt, còi, cổng. Logic quyết định nằm riêng ở `lib/logic/` |
| `firmware/cam01/` | ESP32-CAM: trả ảnh qua HTTP |
| `firmware/hwtest/` | Kiểm tra từng khối phần cứng, không cần Wi-Fi |
| `server/` | Node.js: MQTT, MongoDB, REST, Socket.IO, bot Telegram; dashboard ở `server/public/` |
| `vision/` | Python + OpenCV: lấy ảnh từ camera, tìm dải phản quang |
| `shared/` | Chủ đề MQTT, giới hạn lệnh, cấu hình mặc định, dùng chung cho server và bộ giả lập |
| `broker/` | Cấu hình Mosquitto, phân quyền theo chủ đề |
| `tools/` | Bộ giả lập node01 và camera, công cụ đo số liệu |

## Chạy nhanh bằng bộ giả lập (không cần mạch)

Cần Node.js 18+, Mosquitto và MongoDB đang chạy. Mở 3 cửa sổ dòng lệnh ở thư mục gốc:

```sh
mosquitto -c broker/mosquitto.dev.conf                                  # cửa sổ 1
cd server && cp .env.example .env && npm install && npm start           # cửa sổ 2
cd tools && npm install && node sim_node.js --no-vision --warmup 5      # cửa sổ 3
```

Mở `http://localhost:3000` và đăng nhập bằng `ADMIN_PASSWORD` trong `server/.env`. Để chạy với mạch thật, xem [DEPLOY.md](DEPLOY.md), mục 4.

## Tình trạng

| Phần | Đã kiểm thử |
| --- | --- |
| Logic node01 | 20/20 ca kiểm thử (`pio test -e native`); bản JavaScript của bộ giả lập 18/18 (`npm test` trong `tools/`) |
| node01 trên mạch thật (16/12/2026) | Gas Khu A, độ ẩm Khu B, quạt, còi, cổng; chạy 32,5 phút không mất bản tin nào |
| ESP32-CAM và xử lý ảnh | 5/5 lượt kiểm tra cổng cho kết quả đúng |
| Server, dashboard, bot Telegram | Chạy với mạch thật và với bộ giả lập |
| Tài khoản và phân quyền Mosquitto | Đã cấu hình, chưa chạy thử trên mạch thật |

## Dùng khi phát triển

**Bộ giả lập** (`tools/sim_node.js`):

- `--warmup 5`: làm nóng MQ-2 trong 5 s thay vì 60 s.
- `--no-vision`: giả lập cả node01 và camera. `--vision-only`: chỉ giả lập camera, dùng khi có node01 thật mà chưa có ESP32-CAM.
- `--url mqtt://host:port`: dùng broker khác.
- Nhấn `h` để xem phím tắt: `a`/`b` xịt gas, `p` bấm nút cổng, `m` có người tới cổng, `o` ngắt mạng.

**Xem bản tin và gửi lệnh bằng tay:**

```sh
mosquitto_sub -t 'hazmat/#' -v
mosquitto_pub -t hazmat/khuA/node01/cmd -m '{"cmd_id":"t1","action":"fan","value":"on","duration_s":60}'
mosquitto_pub -t hazmat/sys/node01/cmd  -m '{"cmd_id":"t2","action":"silence"}'
mosquitto_pub -t hazmat/cong/node01/cmd -m '{"cmd_id":"t3","action":"gate_check","source":"dashboard"}'
mosquitto_pub -t hazmat/cong/node01/cmd -m '{"cmd_id":"t4","action":"pir","value":"off"}'
```

**Đo số liệu khi chạy thử:** `cd tools && node kb_monitor.js`. Công cụ nghe mọi bản tin MQTT, tính tỉ lệ mất gói, độ trễ lệnh, thời gian quạt và còi phản ứng, độ trễ cổng. Nhấn Ctrl+C để in bảng tổng kết; log đầy đủ ở `tools/logs/`.

**Dò lỗi phần cứng:** nạp `firmware/hwtest` rồi mở `pio device monitor`. Gõ `r` `g` `b` bật/tắt đèn đỏ, đèn xanh, còi; `1` `2` relay; `0` tắt hết; `d` dò chân OUT của DHT11; `t` thử DHT11 và giải mã từng bit.

**Chỉnh ngưỡng nhận dải phản quang:** đặt khoảng 10 ảnh có áo (tên chứa `ppe`) và 10 ảnh không áo (tên chứa `noppe`) vào `vision/samples/`, rồi chạy trong `vision/`:

```sh
python ppe_detect.py samples/*.jpg --save out/
python ppe_detect.py samples/*.jpg --s-max 50 --v-min 230 --save out/   # thử ngưỡng khác
```

Lệnh in độ chính xác và ma trận nhầm lẫn. Ghi bộ ngưỡng tốt nhất vào `vision/.env`.

## Thông tin bí mật

Mật khẩu và token chỉ nằm trong `server/.env`, `vision/.env`, `firmware/node01/include/config.h`, `firmware/cam01/include/wifi_config.h` và `broker/passwd`. Các file này không có trong mã nguồn; tạo chúng từ file `*.example*` (xem [DEPLOY.md](DEPLOY.md), mục 7).
