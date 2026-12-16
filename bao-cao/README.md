# Báo cáo và slide

| File | Nội dung |
| --- | --- |
| [TONG-QUAN-HE-THONG.md](TONG-QUAN-HE-THONG.md) | **Đọc trước:** hệ thống giám sát gì, các tình huống và cách phản ứng, 4 yêu cầu của thầy, kết quả đo, giới hạn |
| [KHUNG-BAO-CAO.md](KHUNG-BAO-CAO.md) | Dàn ý báo cáo |
| [KHUNG-SLIDE.md](KHUNG-SLIDE.md) | Dàn ý slide |
| [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md) | Số đo, kết quả thử trên mạch thật (16/12), sự cố đã gặp |
| [hinh/](hinh/) | Sơ đồ đấu dây breadboard, sơ đồ chân ESP32, ảnh mạch thật, ảnh kết quả cắt từ video demo |

Nguồn nội dung chính là [docs/SPEC-he-thong-IoT-kho-hoa-chat.md](../docs/SPEC-he-thong-IoT-kho-hoa-chat.md). Hướng dẫn cài đặt và chạy nằm ở [README](../README.md) gốc.

**Số liệu chỉ lấy từ SO-LIEU-DA-CO.md.** Số nào chưa có thì ghi `[CHỜ]`.

Muốn chụp dashboard khi chưa có mạch: chạy Mosquitto, bộ giả lập `tools/sim_node.js` và server theo README gốc mục 1–3, rồi mở `http://localhost:3000`.

Muốn nhờ AI viết một mục: cho AI đọc đúng mục SPEC và file code liên quan. Ví dụ:
```
Đọc docs/SPEC-he-thong-IoT-kho-hoa-chat.md mục 6.4, 6.5 và
firmware/node01/lib/logic/logic.cpp. Viết mục "Máy trạng thái gas và điều
khiển quạt" cho báo cáo đồ án, tiếng Việt, khoảng 1 trang, có bảng trạng thái.
Chỉ dùng thông tin trong file, không thêm số liệu.
```
AI hay đoán sai số chân, tên topic và ngưỡng, nên viết xong nhớ đối chiếu lại với SPEC.
