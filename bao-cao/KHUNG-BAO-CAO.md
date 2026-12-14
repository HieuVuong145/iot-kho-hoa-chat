# Khung báo cáo: Hệ thống IoT giám sát kho hóa chất

Mỗi mục gồm:
- **Viết gì:** nội dung cần có.
- **Nguồn:** file trong repo để lấy nội dung.
- **Hình/bảng:** hình hoặc bảng nên có.
- Nhãn trạng thái:
  - **[NGAY]**: viết được ngay.
  - **[CHỜ PHẦN CỨNG]**: cần số đo hoặc ảnh từ mạch thật, xem [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md).

Khi viết, xóa các dòng hướng dẫn và thay bằng nội dung. Mục nào nhóm thấy thừa so với yêu cầu của giảng viên thì bỏ.

> **Lưu ý:** node01 ban đầu dùng ESP32 DevKit 30 chân (như SPEC mục 4.1). Board này đã hỏng và được thay bằng **ESP32 DevKitC V4**, cùng tên chân nên code không đổi (xem SO-LIEU-DA-CO.md). Cửa **không dùng servo**: đèn xanh báo "cửa mở khóa".

---

## Phần đầu

- **Bìa:** tên trường, khoa, môn học, tên đề tài, giảng viên hướng dẫn, danh sách thành viên kèm MSSV, thời gian.
- **Lời cảm ơn.**
- **Mục lục; danh mục hình; danh mục bảng.** Để Word tự tạo.
- **Bảng thuật ngữ, viết tắt:** IoT, MQTT, QoS, LWT, ACK, GPIO, ADC, PWM, NVS, HSV, ROI, PPE, REST, NFR, LAN, RSSI, UDP.
- **Bảng phân công công việc:** thành viên, phần việc, mức đóng góp.

## Chương 1. Tổng quan đề tài [NGAY]

### 1.1 Đặt vấn đề
- **Viết gì:** Kho hóa chất có các rủi ro sau:
  - rò rỉ khí dễ cháy;
  - nhiệt độ, độ ẩm vượt mức cho phép;
  - người vào kho không mặc đồ bảo hộ.

  Giám sát thủ công chậm và dễ sót, nên cần một hệ thống tự động, có cảnh báo từ xa.
- **Nguồn:** SPEC mục 1. Có thể tìm thêm vài tai nạn kho hóa chất có thật để dẫn chứng, ghi rõ nguồn.

### 1.2 Mục tiêu
- **Viết gì:** 5 mục tiêu theo SPEC mục 1:
  - giám sát nhiều điểm đo;
  - tự xử lý tại chỗ;
  - điều khiển hai chiều;
  - kiểm tra người vào cổng bằng camera;
  - ứng dụng web và Telegram.

### 1.3 Phạm vi và giới hạn
- **Viết gì:**
  - Mô hình thu nhỏ gồm 2 khu chứa.
  - Những gì **không làm**: không đo nồng độ ppm chính xác, không nhận diện đồ bảo hộ bằng AI, không cập nhật firmware qua mạng (OTA).
- **Nguồn:** SPEC mục 1, đoạn "Phạm vi KHÔNG làm".

### 1.4 Yêu cầu chức năng
- **Viết gì:** liệt kê chức năng cho 2 nhóm người dùng: nhân viên kho và quản trị.
- **Hình/bảng:** Bảng 1.1, các chức năng theo người dùng. Có thể vẽ sơ đồ use case.

### 1.5 Yêu cầu phi chức năng
- **Hình/bảng:** Bảng 1.2, các chỉ tiêu NFR-1 đến NFR-9. Chép từ SPEC mục 13.1.

### 1.6 Bố cục báo cáo
- Mỗi chương một câu tóm tắt.

## Chương 2. Cơ sở lý thuyết và công nghệ [NGAY]

Mỗi mục khoảng nửa trang đến 1 trang. Chỉ trình bày phần liên quan đến đề tài, và ghi nguồn tham khảo.

### 2.1 Internet of Things và mô hình nhiều tầng
- **Viết gì:** 4 tầng: thiết bị, mạng, xử lý, ứng dụng. Gắn với hệ thống này theo sơ đồ ở SPEC mục 2.

### 2.2 Vi điều khiển ESP32 và ESP32-CAM
- **Viết gì:**
  - ESP32: 2 lõi, Wi-Fi 2,4 GHz, ADC, GPIO, FreeRTOS.
  - ESP32-CAM: thêm PSRAM, camera OV3660.
  - Vì sao chọn ESP32 cho đề tài này.
- **Nguồn:** datasheet ESP32 của Espressif. Firmware: [firmware/node01/platformio.ini](../firmware/node01/platformio.ini).

### 2.3 Cảm biến và cơ cấu chấp hành
- **Viết gì:** mỗi linh kiện gồm nguyên lý, thông số chính và cách dùng trong đề tài:
  - **DHT11**: nhiệt độ, độ ẩm; cấp 3,3 V.
  - **MQ-2**: khí gas, khói. Điện trở thay đổi theo nồng độ khí, cần nung nóng trước khi đo. Đầu ra 5 V được chia áp xuống còn tối đa 3,3 V.
  - **HC-SR501**: cảm biến hồng ngoại thụ động, phát hiện người.
  - **Module relay 2 kênh**, **quạt 5 V XD4010**, **còi chủ động TMB12A05**.
  - **Mạch nguồn MB102**: cấp 5 V và 3,3 V cho breadboard.
- **Nguồn:** SPEC mục 4.1 và 4.3; datasheet từng linh kiện.
- **Hình/bảng:** Bảng 2.1, danh sách linh kiện. Thêm ảnh từng linh kiện.

### 2.4 Giao thức MQTT và broker Mosquitto
- **Viết gì:**
  - Mô hình publish/subscribe, broker, topic, ký tự đại diện.
  - QoS 0/1/2, retained message, Last Will (LWT), keepalive.
  - So sánh với HTTP: vì sao MQTT hợp với IoT.
- **Nguồn:** đặc tả MQTT 3.1.1 (OASIS), tài liệu Mosquitto, SPEC mục 5.1.

### 2.5 Nền tảng phía server
- **Viết gì:**
  - Node.js và Express: REST API.
  - Socket.IO: đẩy dữ liệu thời gian thực lên dashboard.
  - MongoDB và Mongoose: lưu số đo, cảnh báo, lệnh.
  - Telegram Bot API.
- **Nguồn:** [server/package.json](../server/package.json), SPEC mục 9.

### 2.6 Xử lý ảnh nhận diện dải phản quang
- **Viết gì:**
  - Không gian màu HSV.
  - Lọc ngưỡng theo độ bão hòa (S) thấp và độ sáng (V) cao.
  - Vùng quan tâm (ROI) và tỉ lệ điểm ảnh; thư viện OpenCV.
- **Nguồn:** [vision/ppe_detect.py](../vision/ppe_detect.py), SPEC mục 8.

### 2.7 Lập trình nhúng: FreeRTOS task, watchdog, NVS
- **Viết gì:**
  - Vì sao tách phần mạng sang task riêng: mạng chậm không làm trễ quạt và còi.
  - Watchdog tự khởi động lại khi chương trình bị treo.
  - NVS lưu cấu hình ngưỡng, để mất mạng vẫn chạy được.
- **Nguồn:** SPEC mục 6.1, 6.2, 6.8; [firmware/node01/src/main.cpp](../firmware/node01/src/main.cpp).

## Chương 3. Phân tích và thiết kế hệ thống [NGAY]

### 3.1 Kiến trúc tổng thể
- **Viết gì:** các khối và luồng dữ liệu; 5 nguyên tắc thiết kế (SPEC mục 2, "Nguyên tắc thiết kế").
- **Hình/bảng:** Hình 3.1, sơ đồ kiến trúc 3 tầng. Vẽ lại đẹp từ sơ đồ chữ trong SPEC mục 2.

### 3.2 Kịch bản hoạt động
- **Viết gì:** 3 luồng chính, mỗi luồng một sơ đồ tuần tự (sequence diagram):
  1. **Phát hiện gas:** cảm biến → node tự bật quạt và còi → MQTT → server → dashboard và Telegram.
  2. **Điều khiển từ xa:** dashboard → server → MQTT → node → ACK → state.
  3. **Kiểm tra cổng:** PIR hoặc nút → node → vision → camera chụp → kết quả → đèn và còi.
- **Nguồn:** SPEC mục 5.5, 6.7, 6.7a, 6.7b, 9.2.

### 3.3 Thiết kế phần cứng
- **Viết gì:**
  - Danh sách thiết bị và gán chân.
  - Chia nguồn: thanh 5 V cho MQ-2, relay, PIR; thanh 3,3 V cho DHT11.
  - Mạch chia áp 10 kΩ / 20 kΩ cho đầu ra MQ-2.
  - Tụ 470 µF chống sụt áp khi quạt khởi động.
  - Còi nối thẳng chân GPIO.
- **Nguồn:** SPEC mục 4.1–4.3; hình có sẵn trong [hinh/](hinh/).
- **Hình/bảng:**
  - Bảng 3.1, gán chân ESP32 (SPEC mục 4.2).
  - Hình 3.3, sơ đồ đấu dây trên breadboard: [hinh/so-do-dau-day-breadboard.png](hinh/so-do-dau-day-breadboard.png).
  - Hình 3.4, các chân ESP32 được dùng: [hinh/so-do-chan-esp32.png](hinh/so-do-chan-esp32.png). Hình vẽ board 30 chân, board DevKitC V4 thay thế có 38 chân, vị trí khác nhưng tên chân giống hệt.
  - Hình 3.5, mạch chia áp MQ-2, kèm công thức tính: V_ra = V_AO × 20k / (10k + 20k), nên 5 V xuống còn khoảng 3,33 V.

### 3.4 Thiết kế giao thức MQTT
- **Viết gì:**
  - Quy ước topic `hazmat/{zone}/{node}/{type}`.
  - Danh sách topic, kèm payload JSON mẫu.
  - Các loại cảnh báo và các lệnh.
  - Cơ chế ACK, retained `state`, LWT `status`.
- **Nguồn:** SPEC mục 5.1–5.5; [shared/contract.js](../shared/contract.js).
- **Hình/bảng:** Hình 3.6, cây topic. Bảng 3.2, các topic: tên, chiều gửi, QoS, retained. Bảng 3.3, các lệnh.

### 3.5 Thiết kế firmware node01
Chia nhỏ thành các mục con:
- **3.5.1 Cấu trúc chương trình và các task.** Nguồn: SPEC mục 6.1, 6.2.
- **3.5.2 Đọc cảm biến và phát hiện lỗi.** Gồm bộ lọc gas lấy 5 mẫu, mỗi mẫu cách 100 ms. Nguồn: SPEC mục 6.3.
- **3.5.3 Máy trạng thái gas và bảng quyết định quạt.** Thứ tự ưu tiên của quạt: báo động > xả khí sau báo động > điều khiển tay > lỗi cảm biến > cảnh báo/nhiệt cao. Nguồn: SPEC mục 6.4, 6.5; [firmware/node01/lib/logic/logic.cpp](../firmware/node01/lib/logic/logic.cpp).
- **3.5.4 Bộ phân xử còi.** Nguồn: SPEC mục 6.6.
- **3.5.5 Máy trạng thái cổng, cảm biến chuyển động và liên động an toàn.** Nguồn: SPEC mục 6.7, 6.7a, 6.7b.
- **3.5.6 Cấu hình từ xa và lưu NVS.** Nguồn: SPEC mục 6.8.
- **3.5.7 Kết nối mạng.**
  - Tự kết nối lại Wi-Fi và MQTT.
  - Đệm cảnh báo khi mất mạng.
  - Tự dò broker bằng UDP broadcast.

  Nguồn: SPEC mục 6.9; [firmware/node01/src/net.cpp](../firmware/node01/src/net.cpp).
- **Hình/bảng:** Hình 3.7, máy trạng thái gas. Hình 3.8, máy trạng thái cổng. Bảng 3.4, bảng quyết định quạt.

### 3.6 ESP32-CAM và dịch vụ nhận diện
- **Viết gì:**
  - Camera chỉ chờ lệnh, không phát video liên tục.
  - Luồng xử lý: nhận lệnh chụp qua MQTT → lấy ảnh qua HTTP `/capture` → lọc HSV → gửi kết quả.
  - Các tham số: `S_MAX`, `V_MIN`, ngưỡng tỉ lệ, ROI.
  - Laptop tự dò địa chỉ camera trong mạng.
- **Nguồn:** SPEC mục 7, 8; [firmware/cam01/src/main.cpp](../firmware/cam01/src/main.cpp), [vision/vision_service.py](../vision/vision_service.py), [vision/ppe_detect.py](../vision/ppe_detect.py).
- **Hình/bảng:** Hình 3.9, các bước xử lý ảnh: ảnh gốc → mặt nạ HSV → kết quả. [CHỜ PHẦN CỨNG] để có ảnh thật.

### 3.7 Thiết kế server và cơ sở dữ liệu
- **Viết gì:**
  - Các collection MongoDB.
  - Server xử lý từng loại bản tin MQTT ra sao.
  - Danh sách REST API.
  - Bot Telegram: các lệnh và cơ chế chống spam.
- **Nguồn:** SPEC mục 9.1–9.4; [server/src/](../server/src/).
- **Hình/bảng:** Bảng 3.5, các collection. Bảng 3.6, REST API. Bảng 3.7, lệnh Telegram.

### 3.8 Thiết kế dashboard
- **Viết gì:**
  - Bố cục: thẻ từng khu, cổng, biểu đồ, bảng sự cố, cấu hình.
  - Hiển thị theo `state` thật của thiết bị.
  - Đăng nhập bằng mật khẩu.
- **Nguồn:** SPEC mục 10; [server/public/](../server/public/).
- **Hình/bảng:** Hình 3.10, ảnh chụp dashboard. Chụp khi chạy với bộ giả lập.

### 3.9 Mạng và bảo mật
- **Viết gì:**
  - Mosquitto có tài khoản riêng cho từng client và ACL.
  - Mật khẩu nằm trong file `.env`, không đưa lên Git.
  - Đăng nhập dashboard.
  - Tự dò broker và camera vì router chặn mDNS.
- **Nguồn:** SPEC mục 11; [broker/](../broker/).

### 3.10 Thiết kế mô hình vật lý
- **Viết gì:** cách chia hộp và vì sao đặt từng thứ ở vị trí đó. Bố trí nhìn từ trên xuống:

  ```
                          30 cm
    ┌──────────────────┬──────────────────┐ ← vách sau: quạt A, quạt B hút ra ngoài
    │  KHU A           │  KHU B           │
    │   [MQ-2]         │   [MQ-2]         │  15 cm, có nắp
    │          [DHT11] │          [DHT11] │
    │ o lỗ xịt gas     │ o lỗ xịt gas     │
    ├────o─────────────┴──────────o───────┤ ← vách ngăn kín, o = lỗ luồn dây
    │ ┌────┬─ hàng a (5V, MQ-2) ─┐ [RELAY]│
    │ │MB  │     breadboard      │        │  10 cm, khoang điều khiển để hở
    │ │102 │  hàng j: LED, còi,  │ [ESP32]│
    │ └────┴──────── nút ────────┘        │
    └──[CAM]───[PIR]────────[CỬA]─────────┘ ← mặt trước
  ```
- **Các điểm chính:**
  - Vách giữa 2 khu và vách ngăn với khoang điều khiển được dán kín mép, để gas khu này không lọt sang khu kia.
  - Mỗi khu có quạt 4010 gắn ở vách sau, hút ra ngoài, và 2–3 lỗ nhỏ sát đáy để gió vào bù.
  - MQ-2 đặt giữa lỗ xịt gas và quạt, cách bìa ít nhất 1 cm. DHT11 đặt xa MQ-2, vì MQ-2 tỏa nhiệt.
  - Mặt trước có camera ngửa lên 20–30°, HC-SR501 có ống giấy che để thu hẹp vùng nhìn, cửa vẽ tượng trưng, đèn xanh đặt ngay trên cửa.
  - Nguồn USB đi vào qua lỗ ở 2 hông hộp.
- **Hình/bảng:** Hình 3.11, vẽ lại sơ đồ trên cho đẹp, hoặc dùng ảnh mô hình thật [CHỜ PHẦN CỨNG].

## Chương 4. Triển khai và kiểm thử

### 4.1 Môi trường và công cụ [NGAY]
- **Viết gì:**
  - Phần cứng: laptop, router Wi-Fi 2,4 GHz.
  - Phần mềm: PlatformIO, Node.js 18+, Python 3.10+ với OpenCV, Mosquitto, MongoDB, VS Code.
  - Công cụ AI hỗ trợ, nếu môn học yêu cầu khai báo.
- **Nguồn:** [README.md](../README.md), mục "Cần cài".

### 4.2 Kiểm thử không cần phần cứng [NGAY]
- **Viết gì:**
  - **Kiểm thử đơn vị logic firmware:** 18 test, đều đạt. Chạy bằng `pio test -e native` trên máy tính.
  - **Bộ giả lập node** `tools/sim_node.js`: dùng để phát triển server và dashboard trước khi có mạch.
- **Nguồn:**
  - [firmware/node01/test/test_logic/test_main.cpp](../firmware/node01/test/test_logic/test_main.cpp)
  - [tools/sim_node.js](../tools/sim_node.js)
  - [tools/sim/logic.test.js](../tools/sim/logic.test.js)
  - SPEC mục 12
- **Hình/bảng:** Bảng 4.1, các nhóm test logic.

### 4.3 Lắp ráp phần cứng [CHỜ PHẦN CỨNG]
- **Viết gì:** quy trình lắp theo khối, từ Khối 0 đến Khối 5, kiểm tra xong khối này mới lắp khối sau.
- **Nguồn:** người làm phần cứng mô tả và cung cấp ảnh.
- **Hình/bảng:** ảnh mạch trên breadboard; ảnh mô hình hoàn chỉnh.

### 4.4 Hiệu chỉnh cảm biến [CHỜ PHẦN CỨNG]
- **Viết gì:**
  - Nung MQ-2, đo nền không khí sạch, đặt ngưỡng gas cảnh báo và báo động.
  - Chỉnh ngưỡng HSV với ảnh thật.
- **Nguồn:** SPEC mục 13.3; SO-LIEU.

### 4.5 Kết quả kiểm thử theo kịch bản [CHỜ PHẦN CỨNG]
- **Hình/bảng:** Bảng 4.2, gồm các cột: kịch bản (KB1–KB6), mô tả, chỉ tiêu, kết quả đo, đạt hay không. Kịch bản và chỉ tiêu chép từ SPEC mục 13.2; kết quả lấy từ SO-LIEU.

### 4.6 Đánh giá theo yêu cầu phi chức năng [CHỜ PHẦN CỨNG]
- **Viết gì:** đối chiếu từng NFR-1 đến NFR-9 với kết quả đo.

### 4.7 Khó khăn và cách giải quyết [NGAY]
- **Viết gì:** mỗi vấn đề viết theo 4 ý: hiện tượng → nguyên nhân → cách giải quyết → kết quả.
- **Nguồn:** [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md), phần "Sự cố đã gặp". Mục này nên có, vì cho thấy nhóm đã thực sự làm và đo đạc.

### 4.8 Giao diện ứng dụng [NGAY]
- **Hình/bảng:** ảnh dashboard ở các trạng thái bình thường, báo động, lỗi cảm biến; tin nhắn Telegram.

## Chương 5. Kết luận và hướng phát triển

### 5.1 Kết quả đạt được [CHỜ PHẦN CỨNG]
- Đối chiếu với mục tiêu ở mục 1.2.

### 5.2 Hạn chế [NGAY]
- **Viết gì:**
  - DHT11 sai số lớn.
  - MQ-2 không đo được ppm và bị ảnh hưởng bởi nhiệt độ, độ ẩm.
  - Lọc HSV nhạy với ánh sáng.
  - Phụ thuộc Wi-Fi 2,4 GHz và mạng LAN.
  - Server chạy trên laptop.

### 5.3 Hướng phát triển [NGAY]
- **Viết gì:**
  - Nhận diện đồ bảo hộ bằng YOLO.
  - Cập nhật firmware qua mạng (OTA).
  - Cảm biến khí chuyên dụng có hiệu chuẩn.
  - Thêm node, dùng ESP-NOW hoặc LoRa cho kho lớn.
  - Đưa server lên cloud.
  - Nguồn dự phòng.

## Tài liệu tham khảo

Chỉ ghi tài liệu nhóm đã thực sự đọc. Gợi ý tìm:
- Datasheet ESP32 và ESP32-CAM (Espressif, AI-Thinker).
- Datasheet DHT11, MQ-2 (Hanwei), HC-SR501.
- Đặc tả MQTT 3.1.1 (OASIS); tài liệu Eclipse Mosquitto.
- Tài liệu Node.js, Express, Socket.IO, MongoDB, Telegram Bot API.
- Tài liệu OpenCV, phần chuyển không gian màu và lọc ngưỡng.
- Tài liệu PlatformIO và Arduino-ESP32.

## Phụ lục

- **A.** Hướng dẫn cài đặt và chạy, lấy từ [README.md](../README.md).
- **B.** Bảng topic MQTT và payload đầy đủ, lấy từ SPEC mục 5.
- **C.** Link GitHub mã nguồn.
- **D.** Ảnh mô hình, ảnh chụp từ camera kèm kết quả nhận diện.
