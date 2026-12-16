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
| ESP32 node mới (DevKitC 38 chân) đặt xa router | Vào Wi-Fi được, MQTT nối được nhưng chập chờn (lỗi -9, -3) | RSSI −72 dBm |

## Kiểm thử phần cứng từng khối (16/12/2026)

Dùng firmware `firmware/hwtest`: không cần Wi-Fi, in trạng thái mọi cảm biến qua Serial mỗi 2 s, điều khiển đèn, còi, relay bằng lệnh gõ từ máy tính. Lắp xong khối nào thử khối đó.

| Khối | Cách thử | Kết quả |
| --- | --- | --- |
| Nguồn | MB102 cấp từ sạc 5 V 1 A; ESP32 cấp qua USB; chung GND | Đèn MB102 và ESP32 sáng, Serial chạy ổn định |
| Đèn, còi | Lệnh bật/tắt đèn đỏ, đèn xanh, còi | Đúng cả 3 |
| Nút | Nhấn 6 lần | Ghi nhận đủ 6 lần nhấn, 6 lần thả |
| DHT11 × 2 | Đọc liên tục; giải mã 40 bit bằng tay và kiểm tra tổng | Khu A 24,0–26,9 °C, 57–64 %; Khu B 25,8–29,8 °C, 54–60 %; tổng kiểm tra đúng |
| MQ-2 × 2 (ADC 12 bit, qua chia áp 10 kΩ/20 kΩ) | Đọc từ lúc cấp điện | Mấy phút đầu 1 800–3 400, giảm dần; ổn định ở **430–530** (Khu A ~525, Khu B ~435), dưới ngưỡng cảnh báo 1000/1200 |
| MQ-2: đúng khu | Rút dây AO Khu A | Khu A về 0, Khu B giữ ~1 170: không nhầm chân |
| Relay 2 kênh | Lệnh bật/tắt từng kênh 3 s, khi 2 MQ-2 đang chạy | ESP32 nhận lệnh, không bị khởi động lại. Trưa 16/12: nối dài dây đen quạt xong, mỗi kênh chạy 15 s, cả hai quạt quay, DHT vẫn đọc đều (nguồn không sụt). Lúc đầu kênh 1 chạy nhầm quạt Khu B: đổi chéo hai dây IN1/IN2 trên relay là đúng |
| HC-SR501 | Rời xa cảm biến, rồi vẫy tay | Về 0 sau khoảng 88 s, lên 1 khi vẫy tay |
| ESP32-CAM + lọc HSV (S ≤ 60, V ≥ 220, ngưỡng tỉ lệ 0,02, có flash) | Người ngồi cách ~1 m, áo phản quang 2 dải bạc | Nền không người **0,003**; người không áo **0,0008**; người mặc áo **0,250**: tách rất xa ngưỡng. Nền có mảng tường trắng bị flash chiếu: **0,16–0,24** (báo nhầm có áo), phải xoay camera tránh tường trắng |
| ESP32-CAM: thời gian tải ảnh qua Wi-Fi | Đặt CAM sát sàn, xa router | Ảnh 640×480: > 8 s, hay đứt giữa chừng (ping vẫn thông). Ảnh 320×240: **0,4–0,9 s**. Chạy demo với 320×240 (`CAM_FRAMESIZE=5`) |
| Cổng, chạy thật (bấm nút → đèn) | Đã dời CAM gần router; mặc áo, rồi không áo | Có áo: cho vào, tỉ lệ 0,319, vision xử lý **826 ms**. Không áo: từ chối, tỉ lệ 0,000, **1 211 ms**. Lúc CAM còn xa router: 2 lần từ chối vì không lấy được ảnh (`cam_unreachable`) |

## Kết quả kiểm thử trên mạch thật (buổi chạy 16/12)

Chỉ ghi những phép thử đã chạy. Số đo lấy tự động bằng `tools/kb_monitor.js` (đọc mọi bản tin MQTT), log `tools/logs/kb-2026-12-16T07-16-50.jsonl`. Thời gian quạt, còi tính từ bản tin telemetry (chu kỳ 2 s), nên có thể sai tới 1 chu kỳ.

| Phép thử | Cách làm | Kết quả |
| --- | --- | --- |
| Truyền dữ liệu liên tục | Để hệ thống chạy 32,5 phút | Mỗi khu nhận **975/975** bản tin, mất **0 %**, chu kỳ 2,00 s. Node không khởi động lại, bộ nhớ trống (heap) giữ nguyên 211 512 B |
| Rò gas Khu A | Xịt gas bật lửa vào MQ-2 Khu A, 2 lần | Quạt A bật sau **78 ms** và **80 ms**. Lần 2, còi kêu sau **137 ms**. Lần 1, còi kêu khi gas lên tới mức báo động (khoảng 2 s sau khi vượt ngưỡng cảnh báo). Lần 2 gas lan sang Khu B: quạt B bật sau **33 ms** |
| Độ ẩm Khu B | Hà hơi vào DHT11 Khu B | Độ ẩm vượt 70 % (70,3 %), quạt B bật sau khoảng 1 s; độ ẩm về 66,8 % thì quạt tắt. Quạt A không đổi |
| Điều khiển từ xa | 4 lệnh `/fan khuA on/off` qua Telegram | Node xác nhận (ack) sau **25–39 ms**, trung bình 31 ms; không lệnh nào bị từ chối hay mất |
| Kiểm tra cổng | 5 lượt bấm nút: có áo, không áo, kho đang có gas | Đúng **5/5** lượt: có áo cho vào 2, không áo từ chối 1, kho có gas từ chối ngay 2. Thời gian ra kết quả 0–861 ms; riêng phần xử lý ảnh 475–803 ms |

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
- **Chẩn đoán:** chip USB vẫn sống mà đèn nguồn tắt, nên nghi IC ổn áp 3,3 V trên board bị hỏng (chưa kiểm chứng, đã thay board).
- **Giải quyết:** thay bằng ESP32 DevKitC 38 chân (ESP32-WROOM-32D). Số GPIO giữ nguyên nên không phải sửa code, chỉ vị trí chân trên board khác.

### 6. Cả hai DHT11 báo lỗi
- **Hiện tượng:** đọc DHT11 luôn thất bại ở cả hai khu.
- **Chẩn đoán từng bước bằng firmware hwtest:**
  1. Chưa bật MB102: DHT lấy điện từ thanh 3,3 V của MB102.
  2. Đọc mức chân OUT khi bật điện trở kéo xuống trong ESP32: chân lên mức cao nghĩa là module có điện và dây OUT đã nối.
  3. Gửi xung đánh thức, đếm số xung DHT trả lời (đủ là khoảng 41), giải mã 40 bit và kiểm tra tổng.
  4. Đổi chỗ hai module để biết lỗi nằm ở module hay ở dây.
- **Nguyên nhân tìm được:** đầu đực của dây + nằm hờ trên lỗ thanh nguồn, chưa cắm vào; một số dây lỏng. [CHỜ: người lắp bổ sung nguyên nhân cuối cùng nếu có]
- **Kết quả:** cả hai DHT đọc được, tổng kiểm tra đúng.
- **Bài học:** dây cắm hờ là lỗi hay gặp nhất trên breadboard; nên có công cụ đo từng tầng (điện, tín hiệu, dữ liệu) thay vì đoán.

### 7. Một module MQ-2 không sáng đèn, có mùi khét
- **Mùi khét:** sợi đốt của MQ-2 mới đốt lần đầu, cháy lớp tạp chất của nhà sản xuất. Không có linh kiện nào nóng bất thường; mùi hết sau ít phút.
- **Module không sáng:** đổi hai module cho nhau thì module nào cắm vào bộ dây cũ cũng tối, nên lỗi ở **dây jumper đứt ngầm**, không phải module.
- **Giải quyết:** thay dây. Cả hai module sáng, đọc được.

### 8. Quạt Khu B tự quay, báo lỗi cảm biến gas dù MQ-2 vẫn sáng đèn (16/12)
- **Hiện tượng:** đang để yên, Khu B chuyển sang `fault`, alert `sensor_error` (mq2), quạt B bật (chế độ an toàn khi không đọc được gas). Đèn MQ-2 B vẫn sáng, dây không lỏng.
- **Nguyên nhân:** không khí sạch, MQ-2 B qua cầu chia áp chỉ đọc 47–60, sát ngưỡng "tuột dây" 50 của firmware.
- **Giải quyết:** hạ ngưỡng tuột dây xuống 20 (tuột dây AO thật đọc ~0, đã thử ở khối 3), thêm test đọc 47 kéo dài không được báo lỗi; nạp lại node01.
- **Bài học:** ngưỡng phát hiện lỗi phải chọn theo số đo thật ở điều kiện sạch nhất, không chỉ theo lúc thử trên bàn.

### 9. [Thêm sự cố mới ở đây]
