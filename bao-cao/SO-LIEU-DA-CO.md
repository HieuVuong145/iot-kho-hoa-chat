# Số liệu, kết quả thử và sự cố

Người làm phần cứng cập nhật file này mỗi khi đo được số mới. Người viết báo cáo **chỉ lấy số từ đây**. Chưa có số thì ghi `[CHỜ: ...]` trong báo cáo.

## Kiểm thử không cần phần cứng

| Nội dung | Kết quả | Ghi chú |
| --- | --- | --- |
| Test logic firmware (`pio test -e native`) | 19/19 đạt | Máy trạng thái gas, nhiệt độ, độ ẩm, bảng quyết định quạt, phân xử còi, cổng |
| Bộ giả lập: hà hơi vào Khu B (độ ẩm ~84 %) | `humid_high`, chỉ quạt B bật; độ ẩm về ~61 % thì `humid_clear`, quạt B tắt | Dashboard và cơ sở dữ liệu ghi đúng cảnh báo |
| Server và dashboard với bộ giả lập `tools/sim_node.js` | Chạy đúng | Hiện số đo, cảnh báo, lệnh và ACK |
| Firmware node01, cam01 | Biên dịch và nạp được | |

## Đo trên phần cứng (12/2026)

| Nội dung | Kết quả | Điều kiện |
| --- | --- | --- |
| ESP32-CAM nhận camera | OV3660, có PSRAM | Đế nạp MB |
| Kích thước ảnh | 640 × 480, khoảng 12 KB (JPEG) | |
| Thời gian chụp và tải 1 ảnh, CAM đặt xa router | 4–20 s, có ảnh bị đứt giữa chừng | RSSI −64 đến −76 dBm; ping tới CAM mất khoảng 60 % |
| Thời gian chụp và tải 1 ảnh, CAM đặt gần router | **1,2–1,6 s**, 5/5 ảnh đầy đủ | RSSI khoảng −60 dBm. Đạt chỉ tiêu ≤ 2 s |
| Ping từ laptop tới router | Mất 0 %, khoảng 3 ms | |
| Ping từ laptop tới ESP32 node | Mất 25–34 % | Kênh 2,4 GHz số 7 bị nghẽn |
| ESP32 node tự dò broker | Tìm được broker 192.168.1.x:1883 | Dò bằng UDP broadcast |

## Kết quả kiểm thử theo kịch bản (SPEC mục 13.2)

| KB | Nội dung | Chỉ tiêu | Kết quả | Đạt? |
| --- | --- | --- | --- | --- |
| KB1 | Giám sát 30 phút; rút nguồn node | Mất gói ≤ 1 %; báo offline ≤ 10 s | [CHỜ] | |
| KB2 | Xịt gas vào Khu A | Quạt và còi ≤ 2 s; Telegram ≤ 5 s | [CHỜ] | |
| KB2b | Hà hơi vào DHT11 Khu B | Quạt B bật, Khu A không đổi | [CHỜ] | |
| KB3 | Điều khiển, cấu hình từ xa | ACK ≤ 3 s | [CHỜ] | |
| KB4 | Kiểm tra cổng (≥ 60 lần thử) | Kết quả ≤ 2 s; đúng ≥ 85 % | [CHỜ] | |
| KB5 | Rút dây cảm biến | Báo lỗi ≤ 6 s, quạt bật | [CHỜ] | |
| KB6 | Chạy liên tục 2 giờ | Không reset | [CHỜ] | |

## Sự cố đã gặp và cách giải quyết

Dùng cho báo cáo mục 4.7 và slide 14.

### 1. Camera chụp chậm, ảnh bị đứt
- **Hiện tượng:** mỗi ảnh mất 4–20 s, có ảnh bị cắt dở.
- **Nguyên nhân:** sóng Wi-Fi tới ESP32-CAM yếu (RSSI −64 đến −76 dBm), mất gói khoảng 60 %. ESP32-CAM có anten trên mạch nhỏ.
- **Giải quyết:** đặt camera gần router hơn. Thêm log cường độ sóng (RSSI) mỗi 10 s để theo dõi.
- **Kết quả:** chụp 1,2–1,6 s, 5/5 ảnh đầy đủ.

### 2. Laptop dùng Wi-Fi 5 GHz, ESP32 chỉ dùng được 2,4 GHz
- **Hiện tượng:** kết nối MQTT của node chập chờn.
- **Giải quyết:** chuyển laptop sang cùng mạng 2,4 GHz. Vẫn còn mất gói khoảng 25 % vì kênh 7 bị nghẽn.
- **Bài học:** đo chất lượng mạng (ping, RSSI) trước khi nghi ngờ code.

### 3. Node mất kết nối MQTT (lỗi -9: không nhận được phản hồi đúng hạn)
- **Nguyên nhân:** mạng mất gói, thời gian chờ phản hồi chỉ 2 s.
- **Giải quyết:**
  - Tăng thời gian chờ lên 5 s.
  - Reset watchdog giữa các bước kết nối.
  - Kết nối dở dang thì đóng hẳn rồi mới thử lại.
  - ESP32 không tự kết nối lại Wi-Fi với một số mã lỗi (lý do 15, 39), nên thêm tự thử lại mỗi 10 s.

### 4. Đổi mạng thì phải nạp lại code vì IP laptop thay đổi
- **Thử lần 1:** dùng mDNS (`ten-may.local`). Không được, vì router chặn multicast.
- **Giải quyết:**
  - ESP32 gửi gói UDP broadcast hỏi "broker ở đâu", server trả lời địa chỉ của mình (cổng 47883).
  - Dịch vụ vision tìm camera cũng theo cách này (cổng 47884).
- **Kết quả:** đổi mạng hay đổi IP không cần nạp lại code.

### 5. ESP32 node hỏng giữa chừng
- **Hiện tượng:** đèn nguồn trên board tắt, cắm nguồn ngoài cũng không sáng. Máy tính vẫn nhận chip USB (CH340), nhưng công cụ nạp không liên lạc được với ESP32.
- **Chẩn đoán:** chip USB vẫn sống mà đèn nguồn tắt, nên nghi IC ổn áp 3,3 V trên board bị hỏng. Cách kiểm chứng: cấp 3,3 V thẳng vào chân 3V3, đi vòng qua ổn áp [CHỜ: kết quả phép thử].
- **Giải quyết:** thay bằng ESP32 DevKitC V4. Tên chân giữ nguyên nên không phải sửa code.

### 6. [Thêm sự cố mới ở đây]
