# Làm báo cáo và slide: hướng dẫn cho nhóm

Thư mục này là khung để cả nhóm viết báo cáo và làm slide trong lúc phần cứng đang được lắp và kiểm thử.

| File | Dùng để |
| --- | --- |
| [KHUNG-BAO-CAO.md](KHUNG-BAO-CAO.md) | Dàn ý báo cáo. Mỗi mục ghi cần viết gì, lấy nội dung từ file nào, cần hình/bảng gì |
| [KHUNG-SLIDE.md](KHUNG-SLIDE.md) | Dàn ý slide thuyết trình, từng slide một |
| [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md) | Số đo, kết quả thử và sự cố đã gặp. **Chỉ lấy số liệu từ đây**, không tự bịa |

## Đọc gì trước

1. [README.md](../README.md) ở thư mục gốc: hệ thống gồm những phần nào, chạy thế nào.
2. [docs/SPEC-he-thong-IoT-kho-hoa-chat.md](../docs/SPEC-he-thong-IoT-kho-hoa-chat.md): đặc tả đầy đủ. Đây là nguồn chính cho chương 1–3.

## Phân công

Chép bảng này và dàn ý trong KHUNG-BAO-CAO.md sang tài liệu chung của nhóm (Google Docs hoặc Word), rồi điền tên để ai cũng biết ai đang viết phần nào. Repo này chỉ để đọc mã nguồn và số liệu; số liệu mới sẽ được cập nhật vào SO-LIEU-DA-CO.md.

| Phần | Người làm | Hạn | Trạng thái |
| --- | --- | --- | --- |
| Phần đầu (bìa, lời cảm ơn, thuật ngữ) + Chương 1 | | | |
| Chương 2: Cơ sở lý thuyết | | | |
| Chương 3.1–3.4: Kiến trúc, phần cứng, MQTT | | | |
| Chương 3.5–3.10: Firmware, vision, server, dashboard, bảo mật | | | |
| Chương 4: Triển khai, kiểm thử (chờ phần cứng) | | | |
| Chương 5 + tài liệu tham khảo + ghép, định dạng | | | |
| Slide | | | |
| Phần cứng, kiểm thử, số liệu | [người làm phần cứng] | | Đang làm |

## Quy ước

- **Không bịa số liệu.** Số đo, thời gian phản hồi, tỉ lệ đúng chỉ lấy từ [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md). Chỗ chưa có số thì ghi `[CHỜ: tên số liệu]` để điền sau.
- Mục nào chưa viết được vì còn chờ phần cứng thì ghi `[CHỜ PHẦN CỨNG]`.
- Hình và bảng đánh số theo chương (Hình 3.2, Bảng 4.1). Mỗi hình có chú thích bên dưới, mỗi bảng có tên bên trên.
- Tên trong code (topic MQTT, tên biến, tên file) để nguyên, không dịch.
- Nếu môn học yêu cầu khai báo công cụ AI đã dùng (viết code, viết báo cáo), ghi ở mục 4.1.

## Lấy hình ở đâu

| Hình | Cách lấy |
| --- | --- |
| Sơ đồ đấu dây, sơ đồ chân ESP32 | Có sẵn trong [hinh/](hinh/) |
| Kiến trúc, cây topic, máy trạng thái | Vẽ lại từ SPEC mục 2, 5, 6 (draw.io, PowerPoint...) |
| Dashboard, tin Telegram | Chạy server với bộ giả lập, không cần phần cứng (README gốc, mục 2 và 3) |
| Ảnh mạch thật, mô hình hộp, demo | Người làm phần cứng chụp và đưa vào thư mục `bao-cao/hinh/` |

## Dùng AI để viết từ mã nguồn

Mở repo bằng Claude Code, Cursor hoặc Copilot, hoặc dán nội dung file vào ChatGPT hay Claude. Mỗi lần chỉ nhờ viết một mục, và luôn chỉ rõ file nguồn. Một vài câu lệnh mẫu:

**Viết một mục của báo cáo:**
```
Đọc docs/SPEC-he-thong-IoT-kho-hoa-chat.md mục 6.4 và 6.5, và file
firmware/node01/lib/logic/logic.cpp. Viết mục 3.5.3 "Máy trạng thái gas và
điều khiển quạt" cho báo cáo đồ án IoT, tiếng Việt, văn phong báo cáo kỹ
thuật, khoảng 1 trang. Có một bảng các trạng thái và điều kiện chuyển.
Chỉ dùng thông tin có trong file, không thêm số liệu.
```

**Vẽ sơ đồ:**
```
Từ SPEC mục 6.7 (máy trạng thái cổng), viết sơ đồ trạng thái bằng Mermaid
(stateDiagram-v2), nhãn tiếng Việt, để tôi dán vào draw.io hoặc mermaid.live.
```

**Giải thích code để thuyết trình:**
```
Đọc server/src/mqtt.js và server/src/services/alerts.js. Giải thích ngắn gọn
cho sinh viên: server nhận một cảnh báo gas từ MQTT, lưu vào MongoDB và gửi
Telegram theo những bước nào? Trả lời bằng danh sách 5–7 bước.
```

**Làm slide:**
```
Đọc bao-cao/KHUNG-SLIDE.md slide 8 và SPEC mục 6.4–6.6. Viết nội dung cho
slide này: tiêu đề, tối đa 4 gạch đầu dòng, gợi ý hình minh họa, và lời nói
khoảng 45 giây.
```

Viết xong thì **tự đọc lại và đối chiếu với SPEC**: AI hay đoán sai số chân, tên topic, ngưỡng.

## Chạy hệ thống mà không cần phần cứng

Xem [README.md](../README.md) gốc, mục 1–3: chạy Mosquitto, bộ giả lập `tools/sim_node.js` và server, rồi mở `http://localhost:3000`. Bộ giả lập phát dữ liệu giống ESP32 thật, nên chụp dashboard, thử lệnh điều khiển và thử cảnh báo đều được.

Các file chứa mật khẩu (`.env`, `config.h`, `wifi_config.h`, `broker/passwd`) không có trong repo. Muốn chạy thì sao chép từ file `*.example*` tương ứng rồi điền giá trị của mình.
