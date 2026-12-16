# Dàn ý báo cáo: Hệ thống IoT giám sát kho hóa chất

Mỗi mục có gợi ý nội dung, kèm chỗ tham khảo trong [SPEC](../docs/SPEC-he-thong-IoT-kho-hoa-chat.md) hoặc trong code. Mục ghi **[CHỜ PHẦN CỨNG]** cần ảnh hoặc số đo thật, sẽ được cập nhật vào [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md).

Phần cứng hiện tại khác SPEC ở 2 điểm:
- ESP32 30 chân ban đầu đã hỏng, được thay bằng **ESP32 DevKitC 38 chân (WROOM-32D)**. Số GPIO giữ nguyên, chỉ vị trí chân trên board khác.
- Cửa **không dùng servo**: đèn xanh báo "cửa mở khóa".

---

**Phần đầu:** bìa, lời cảm ơn, mục lục, danh mục hình và bảng, bảng viết tắt (MQTT, QoS, LWT, GPIO, ADC, HSV, ROI, NFR...).

## Chương 1. Tổng quan
1.1 **Đặt vấn đề:** các rủi ro trong kho hóa chất là rò rỉ gas, nhiệt độ và độ ẩm vượt mức, người vào kho không mặc đồ bảo hộ. *(SPEC 1)*
1.2 **Mục tiêu:**
- giám sát nhiều điểm đo;
- tự xử lý tại chỗ;
- điều khiển hai chiều;
- kiểm tra người vào cổng bằng camera;
- dashboard và Telegram.

1.3 **Phạm vi và giới hạn:** không đo nồng độ ppm, không nhận diện bằng AI, không cập nhật firmware qua mạng (OTA). *(SPEC 1)*
1.4 **Yêu cầu chức năng:** theo 2 nhóm người dùng, nhân viên kho và quản trị. Nêu rõ 2 khu chứa 2 loại hóa chất khác nhau: Khu A chất dễ cháy, Khu B chất kỵ ẩm. *(SPEC 6.8a)*
1.5 **Yêu cầu phi chức năng:** bảng NFR-1 đến NFR-9. *(SPEC 13.1)*

## Chương 2. Cơ sở lý thuyết và công nghệ
2.1 **IoT và mô hình nhiều tầng.**
2.2 **ESP32 và ESP32-CAM** (OV3660, PSRAM).
2.3 **Cảm biến và cơ cấu chấp hành:**
- DHT11;
- MQ-2 (nung nóng, chia áp);
- HC-SR501;
- relay, quạt 5 V, còi chủ động;
- mạch nguồn MB102.

*(SPEC 4.1, 4.3)*
2.4 **MQTT và Mosquitto:** publish/subscribe, QoS, retained, LWT, keepalive; so sánh với HTTP. *(SPEC 5.1)*
2.5 **Phía server:** Node.js, Express, Socket.IO, MongoDB, Telegram Bot API. *(SPEC 9)*
2.6 **Xử lý ảnh:** không gian màu HSV, lọc ngưỡng, vùng quan tâm (ROI), OpenCV. *(SPEC 8, `vision/ppe_detect.py`)*
2.7 **Lập trình nhúng:** task FreeRTOS, watchdog, lưu cấu hình trong NVS. *(SPEC 6.1, 6.2, 6.8)*

## Chương 3. Thiết kế hệ thống
3.1 **Kiến trúc tổng thể và nguyên tắc thiết kế.** *(SPEC 2)*
3.2 **Kịch bản hoạt động:** 3 sơ đồ tuần tự.
- phát hiện gas;
- điều khiển từ xa;
- kiểm tra cổng.

*(SPEC 5.5, 6.7, 9.2)*
3.3 **Phần cứng:**
- gán chân;
- chia nguồn 5 V và 3,3 V;
- mạch chia áp MQ-2;
- sơ đồ đấu dây, có sẵn trong [hinh/](hinh/).

*(SPEC 4)*
3.4 **Giao thức MQTT:**
- cây topic;
- payload;
- cảnh báo, lệnh, ACK.

*(SPEC 5, `shared/contract.js`)*
3.5 **Firmware node01:**
- đọc cảm biến và phát hiện lỗi;
- máy trạng thái gas; cảnh báo nhiệt độ, độ ẩm;
- bảng ưu tiên quạt;
- hồ sơ ngưỡng riêng của 2 khu *(SPEC 6.8a)*;
- phân xử còi;
- máy trạng thái cổng, PIR, liên động an toàn;
- cấu hình từ xa;
- kết nối mạng và tự dò broker.

*(SPEC 6, `firmware/node01/`)*
3.6 **ESP32-CAM và dịch vụ nhận diện phản quang.** *(SPEC 7, 8)*
3.7 **Server:** cơ sở dữ liệu, xử lý MQTT, REST API, bot Telegram. *(SPEC 9)*
3.8 **Dashboard.** *(SPEC 10)*
3.9 **Mạng và bảo mật:**
- tài khoản và ACL cho Mosquitto;
- mật khẩu lưu trong `.env`;
- đăng nhập dashboard;
- tự dò broker và camera.

*(SPEC 11)*

## Chương 4. Triển khai và kiểm thử
4.1 **Môi trường và công cụ:** PlatformIO, Node.js, Python và OpenCV, Mosquitto, MongoDB. Khai báo công cụ AI đã dùng, nếu môn học yêu cầu. *(README gốc)*
4.2 **Kiểm thử không cần phần cứng:** 20 test logic firmware, 18 test bộ giả lập, chạy toàn hệ thống với bộ giả lập node. *(SPEC 12, `tools/`)*
4.3 **Lắp ráp phần cứng:** ảnh mạch thật có đánh số linh kiện, *Hình: `hinh/mach-thuc-te.jpg`*. Mô hình để dạng mạch rời trên mặt phẳng, có ghi nhãn từng khu.
4.4 **Hiệu chỉnh:** ngưỡng gas và ngưỡng HSV. *(Số đo trong SO-LIEU-DA-CO.md.)* Ảnh ESP32-CAM chụp lúc kiểm tra cổng, có khung vùng xét và tỉ lệ dải phản quang: *Hình: `hinh/cam-khong-ao.jpg`* (tỉ lệ 0,000, từ chối), *`hinh/cam-co-ao.jpg`* (tỉ lệ 0,280, cho vào).
4.5 **Kết quả kiểm thử trên mạch thật:** 5 phép thử đã chạy, kèm số đo. *(Bảng trong SO-LIEU-DA-CO.md.)* Ảnh cắt từ video demo, bên trái là mô hình thật, bên phải là dashboard cùng thời điểm:
- rò gas Khu A: *Hình: `hinh/kq-gas-khuA.jpg`*;
- độ ẩm Khu B: *`hinh/kq-do-am-khuB.jpg`*;
- cổng, không áo, bị từ chối: *`hinh/kq-cong-khong-ao.jpg`*;
- cổng, có áo, cho vào: *`hinh/kq-cong-co-ao.jpg`*;
- cổng khi kho có gas, từ chối ngay: *`hinh/kq-cong-kho-co-gas.jpg`*.
4.6 **Khó khăn và giải pháp.** *(SO-LIEU-DA-CO.md)*
4.7 **Giao diện:** dashboard lúc bình thường *(Hình: `hinh/dashboard-binh-thuong.jpg`)* và lúc báo động gas cả hai khu *(`hinh/dashboard-bao-dong.jpg`)*; Telegram: điều khiển quạt bằng lệnh *(`hinh/telegram-dieu-khien.jpg`)*, tin cảnh báo kèm nút và ảnh chụp cổng *(`hinh/telegram-canh-bao.jpg`)*.

## Chương 5. Kết luận
5.1 **Kết quả đạt được**, đối chiếu với mục tiêu.
5.2 **Hạn chế:**
- DHT11 sai số lớn;
- MQ-2 không đo được ppm;
- lọc HSV nhạy với ánh sáng;
- phụ thuộc Wi-Fi 2,4 GHz;
- server chạy trên laptop.

5.3 **Hướng phát triển:**
- nhận diện đồ bảo hộ bằng YOLO;
- cập nhật firmware qua mạng (OTA);
- cảm biến khí có hiệu chuẩn;
- ESP-NOW hoặc LoRa cho kho lớn;
- đưa server lên cloud.

**Tài liệu tham khảo:**
- datasheet ESP32, DHT11, MQ-2, HC-SR501;
- đặc tả MQTT 3.1.1;
- tài liệu Mosquitto, Node.js, Socket.IO, MongoDB, Telegram Bot API, OpenCV.

**Phụ lục:** hướng dẫn chạy, bảng topic đầy đủ, link GitHub.
