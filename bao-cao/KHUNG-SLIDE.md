# Khung slide thuyết trình

Khoảng 16 slide cho 12–15 phút trình bày. Mỗi slide có tối đa 4 gạch đầu dòng, ưu tiên hình. Lời nói để trong phần ghi chú (speaker notes), không viết thành đoạn văn trên slide.

Nhãn **[CHỜ PHẦN CỨNG]**: slide cần ảnh hoặc số đo thật. Lúc đầu để khung trống, điền sau.

| # | Tiêu đề | Nội dung chính | Hình | Nguồn | Người trình bày |
| --- | --- | --- | --- | --- | --- |
| 1 | Tên đề tài | Tên trường, môn, giảng viên hướng dẫn, thành viên | Logo trường, ảnh mô hình | | |
| 2 | Đặt vấn đề | Rò rỉ gas; nhiệt độ, độ ẩm vượt mức; người vào kho không mặc đồ bảo hộ | Ảnh kho hóa chất (ghi nguồn) | Báo cáo 1.1 | |
| 3 | Mục tiêu và phạm vi | 5 mục tiêu; những gì không làm | Biểu tượng cho 5 mục tiêu | Báo cáo 1.2, 1.3 | |
| 4 | Kiến trúc hệ thống | 3 tầng: thiết bị, mạng (MQTT), ứng dụng | Sơ đồ kiến trúc (Hình 3.1) | SPEC mục 2 | |
| 5 | Phần cứng | ESP32 + 2 khu (DHT11, MQ-2, quạt) + cổng (PIR, camera, đèn, còi) | hinh/so-do-dau-day-breadboard.png | SPEC mục 4 | |
| 6 | Mô hình kho | Hộp 30 × 25 × 10 cm, 2 khu kín, khoang điều khiển | Ảnh mô hình thật **[CHỜ PHẦN CỨNG]** | Báo cáo 3.10 | |
| 7 | Giao thức MQTT | Cây topic `hazmat/...`; QoS 1, retained, LWT; ACK cho lệnh | Hình cây topic | SPEC mục 5 | |
| 8 | Tự xử lý tại chỗ | Máy trạng thái gas; thứ tự ưu tiên quạt; vẫn chạy khi mất mạng | Sơ đồ trạng thái gas | SPEC mục 6.4–6.6 | |
| 9 | Kiểm tra người vào cổng | PIR → chụp ảnh → lọc HSV → đèn xanh hoặc đèn đỏ + còi; liên động an toàn | Sơ đồ luồng + ảnh nhận diện **[CHỜ PHẦN CỨNG]** | SPEC mục 6.7, 8 | |
| 10 | Server và Telegram | Node.js, MongoDB, Socket.IO; bot cảnh báo và nhận lệnh | Ảnh chụp tin Telegram | SPEC mục 9 | |
| 11 | Dashboard | Theo dõi thời gian thực, điều khiển, cấu hình ngưỡng, lịch sử | Ảnh chụp dashboard (chạy với bộ giả lập) | SPEC mục 10 | |
| 12 | Demo | Xịt gas → quạt + còi + Telegram; người vào cổng có và không có phản quang | Video demo dự phòng **[CHỜ PHẦN CỨNG]** | SPEC 13.2 (KB2, KB4) | |
| 13 | Kết quả kiểm thử | Bảng chỉ tiêu và kết quả đo | Bảng 4.2 **[CHỜ PHẦN CỨNG]** | SO-LIEU-DA-CO.md | |
| 14 | Khó khăn và giải pháp | Chọn 3 vấn đề hay nhất, ví dụ Wi-Fi yếu, router chặn mDNS, ESP32 hỏng nguồn | Ảnh trước/sau hoặc số đo | SO-LIEU-DA-CO.md | |
| 15 | Kết luận và hướng phát triển | Đạt được gì; hạn chế; YOLO, OTA, cloud | | Báo cáo chương 5 | |
| 16 | Cảm ơn, hỏi đáp | Link GitHub | Mã QR dẫn tới repo | | |

## Lưu ý

- **Luôn quay sẵn video demo.** Wi-Fi ở phòng bảo vệ có thể khác ở nhà. Ít nhất ESP32 phải vào được mạng phát từ điện thoại, nên nhớ đổi tên và mật khẩu Wi-Fi trong `config.h` trước buổi bảo vệ.
- Slide 8, 9 và 14 là phần thể hiện được nhóm tự thiết kế và tự giải quyết vấn đề. Nên dành nhiều thời gian cho 3 slide này.
- Câu hỏi giảng viên hay hỏi, nên chuẩn bị trước:
  - Vì sao chọn MQTT mà không dùng HTTP?
  - Mất mạng thì hệ thống có còn an toàn không?
  - Vì sao cần chia áp cho MQ-2?
  - Lọc HSV sai khi nào?
  - QoS 1 khác QoS 0 thế nào?
