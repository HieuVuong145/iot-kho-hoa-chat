# Dàn ý slide

Khoảng 16 slide cho 12–15 phút. Mỗi slide tối đa 4 gạch đầu dòng, ưu tiên hình; lời nói để trong phần ghi chú. Hình in nghiêng là hình nên đưa vào slide.

1. **Tên đề tài:** trường, môn, giảng viên hướng dẫn, thành viên.
2. **Đặt vấn đề:**
   - rò rỉ gas;
   - nhiệt độ, độ ẩm vượt mức;
   - người vào kho không mặc đồ bảo hộ.
3. **Mục tiêu và phạm vi:** 5 mục tiêu; những gì không làm.
4. **Kiến trúc hệ thống:** 3 tầng gồm thiết bị, MQTT, ứng dụng. *Hình: sơ đồ kiến trúc.*
5. **Phần cứng:** ESP32 điều khiển 2 khu đo và cổng ra vào. *Hình: `hinh/so-do-dau-day-breadboard.png`.*
6. **Mô hình kho:** hộp 30 × 25 × 10 cm. *Hình: ảnh mô hình thật* **[CHỜ PHẦN CỨNG]**
7. **Giao thức MQTT:** cây topic; QoS 1, retained, LWT; lệnh có ACK.
8. **Tự xử lý tại chỗ:** máy trạng thái gas, thứ tự ưu tiên quạt, vẫn chạy khi mất mạng.
9. **Kiểm tra người vào cổng:**
   - PIR phát hiện người;
   - camera chụp ảnh;
   - lọc HSV tìm dải phản quang;
   - bật đèn xanh, hoặc đèn đỏ kèm còi.

   *Hình: ảnh nhận diện thật* **[CHỜ PHẦN CỨNG]**
10. **Server và Telegram:** Node.js, MongoDB, Socket.IO; bot gửi cảnh báo và nhận lệnh.
11. **Dashboard:** *ảnh chụp dashboard (chạy được bằng bộ giả lập).*
12. **Demo:** xịt gas, quạt và còi bật, có tin Telegram; người qua cổng có và không có phản quang. Nhớ **quay sẵn video dự phòng** **[CHỜ PHẦN CỨNG]**
13. **Kết quả kiểm thử:** bảng chỉ tiêu và kết quả đo, lấy từ SO-LIEU-DA-CO.md **[CHỜ PHẦN CỨNG]**
14. **Khó khăn và giải pháp:** 3 vấn đề tiêu biểu, lấy từ SO-LIEU-DA-CO.md.
15. **Kết luận và hướng phát triển.**
16. **Cảm ơn và hỏi đáp:** kèm mã QR dẫn tới repo.

**Câu hỏi giảng viên hay hỏi:**
- Vì sao chọn MQTT mà không dùng HTTP?
- Mất mạng thì kho có còn an toàn không?
- Vì sao phải chia áp cho MQ-2?
- Lọc HSV có thể sai khi nào?
- QoS 1 khác QoS 0 thế nào?
