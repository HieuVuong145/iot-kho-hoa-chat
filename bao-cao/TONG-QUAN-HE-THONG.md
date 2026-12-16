# Tổng quan hệ thống giám sát và cảnh báo kho hóa chất

Tài liệu này giúp các bạn viết báo cáo và slide mà không cần đọc code. Chi tiết kỹ thuật (chân cắm, topic, JSON, logic) nằm trong [SPEC](../docs/SPEC-he-thong-IoT-kho-hoa-chat.md); số đo thật nằm trong [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md).

## 1. Hệ thống làm gì

Hệ thống theo dõi liên tục môi trường trong kho hóa chất, tự xử lý ngay tại chỗ khi có nguy hiểm, báo cho người quản lý từ xa, và kiểm soát người ra vào kho.

Đây là mô hình thu nhỏ: linh kiện đặt trên mặt phẳng, có ghi nhãn từng khu (*Hình: [hinh/mach-thuc-te.jpg](hinh/mach-thuc-te.jpg)*).

Người dùng:

- nhân viên kho: theo dõi, nhận cảnh báo, điều khiển quạt;
- quản trị: đổi ngưỡng, xem lịch sử.

## 2. Kho chia 2 khu, mỗi khu một loại hóa chất

| | Khu A: chất dễ cháy | Khu B: chất kỵ ẩm |
| --- | --- | --- |
| Ví dụ | Dung môi, cồn, xăng dầu, bình gas | Hóa chất hút ẩm hoặc phản ứng với hơi nước (xút NaOH, đất đèn…) |
| Mối nguy chính | Rò rỉ hơi, khí dễ cháy gây cháy nổ | Độ ẩm cao làm hóa chất biến chất |
| Ngưỡng gas (số đọc ADC) | Cảnh báo 1 000, báo động 1 500 (báo sớm hơn) | Cảnh báo 1 200, báo động 1 800 |
| Nhiệt độ tối đa | 35 °C | 40 °C |
| Độ ẩm | Chỉ hiển thị | Quá 70 % thì cảnh báo và bật quạt |
| Thông gió thêm sau báo động | 60 s | 30 s |

Mỗi khu có cảm biến, ngưỡng và quạt riêng, hoạt động độc lập: Khu B bật quạt thì Khu A không bị ảnh hưởng. Ngưỡng đổi được từ xa.

## 3. Giám sát những gì

- **Mỗi khu:** khí gas và khói bằng MQ-2 (nhạy với LPG, propan, metan, hơi cồn, khói); nhiệt độ và độ ẩm bằng DHT11. Gửi lên server mỗi 2 giây.
- **Cổng vào kho:**
  - nút xin vào và cảm biến chuyển động HC-SR501;
  - ESP32-CAM chụp người vào để kiểm tra áo phản quang (đại diện cho đồ bảo hộ);
  - đèn đỏ/xanh báo kết quả.
- **Chính hệ thống:** cảm biến hỏng hay tuột dây, ESP32 và camera còn kết nối không, dữ liệu có bị ngừng gửi không.

## 4. Các tình huống và cách hệ thống phản ứng

| Tình huống | Hệ thống làm gì |
| --- | --- |
| Rò rỉ nhẹ (gas vượt ngưỡng cảnh báo) | Bật quạt hút của khu đó; cảnh báo lên dashboard và Telegram |
| Rò rỉ nặng (vượt ngưỡng báo động) | Bật quạt, còi kêu. Telegram gửi tin khẩn kèm nút “Tắt tiếng còi” và “Đã biết”. Hết gas, quạt vẫn chạy thêm để thông gió |
| Độ ẩm cao ở Khu B | Bật quạt thông gió, cảnh báo |
| Nhiệt độ quá ngưỡng | Bật quạt, cảnh báo |
| Cảm biến gas hỏng hoặc tuột dây | Báo lỗi cảm biến; bật quạt phòng hờ; khóa cửa vì không xác nhận được kho an toàn |
| Người vào không mặc áo phản quang | Từ chối: đèn đỏ, còi kêu 3 tiếng, ghi nhận vi phạm, Telegram gửi kèm ảnh chụp |
| Người vào khi kho đang nguy hiểm (đang rò gas, đang thông gió, cảm biến lỗi) | Từ chối ngay, không cần chụp ảnh, dù có mặc áo |
| Người vào có áo và kho an toàn | Đèn xanh, mở khóa cửa 5 s |
| Mất mạng hoặc server hỏng | ESP32 vẫn tự bật quạt và còi theo ngưỡng đã lưu trong bộ nhớ; server báo thiết bị mất kết nối |

Nguyên tắc chung:

- **An toàn tại chỗ:** phản ứng khẩn cấp do ESP32 tự quyết, không chờ server hay mạng.
- **Lỗi thì nghiêng về an toàn:** không đo được thì bật quạt và khóa cửa.

## 5. Bốn yêu cầu của thầy và chỗ hệ thống đáp ứng

### 5.1 Đưa dữ liệu ngược vào thiết bị

Server và người dùng gửi xuống ESP32 hai loại dữ liệu:

- **Lệnh:** bật/tắt quạt, tắt tiếng còi, kiểm tra cổng, bật/tắt cảm biến chuyển động, khởi động lại. Mỗi lệnh có mã riêng; ESP32 trả lời xác nhận hoặc từ chối kèm lý do. Ví dụ không cho tắt quạt khi đang báo động gas.
- **Cấu hình ngưỡng** của từng khu: gas, nhiệt độ, độ ẩm, chu kỳ gửi. ESP32 kiểm tra hợp lệ, lưu vào bộ nhớ flash, áp dụng ngay không cần nạp lại firmware, rồi báo lại phiên bản đã áp dụng (dashboard ghi “Đã áp dụng (v2)”).

Đã thử thật: 4 lệnh qua Telegram, ESP32 xác nhận sau 25–39 ms (video cảnh 7).

### 5.2 Nhiều điểm đo

Có 3 điểm đo:

- **Khu A, Khu B:** mỗi khu nhiệt độ, độ ẩm, gas và quạt riêng.
- **Cổng:** nút, cảm biến chuyển động, camera.

Thêm khu mới chỉ cần thêm cảm biến và một nhánh topic mới.

### 5.3 Định danh

- **Topic MQTT phân cấp như cây thư mục:** `hazmat/{điểm đo}/{thiết bị}/{loại dữ liệu}`.
  - Ví dụ: `hazmat/khuA/node01/telemetry` (số đo Khu A), `hazmat/khuB/node01/cmd` (lệnh cho Khu B), `hazmat/cong/node01/gate` (kết quả cổng).
  - Dùng ký tự đại diện để nhận nhiều điểm đo cùng lúc: `hazmat/+/node01/cmd`.
- **Mã định danh duy nhất, không trùng:**
  - thiết bị: `node01` (ESP32 chính), `cam01` (ESP32-CAM);
  - điểm đo: `khuA`, `khuB`, `cong`;
  - mỗi lượt qua cổng: `g-{số lần khởi động}-{số thứ tự}`, ví dụ `g-8-11`;
  - mỗi cảnh báo: `node01-{số lần khởi động}-{số thứ tự}`;
  - mỗi lệnh: mã UUID.

  Số lần khởi động được lưu trong flash, nên reset máy không sinh mã trùng.
- **Tìm địa chỉ qua tên bằng gói quảng bá:** IP laptop thay đổi theo mạng. ESP32 phát gói UDP broadcast hỏi “broker ở đâu”, server trả lời địa chỉ của nó. Dịch vụ xử lý ảnh tìm camera theo cách tương tự. Nhờ vậy không phải sửa IP trong firmware mỗi khi đổi mạng.

### 5.4 Đưa lên ứng dụng

- **Dashboard web:**
  - số đo trực tiếp, biểu đồ 10 phút;
  - lịch sử sự cố, ảnh chụp ở cổng, xuất CSV;
  - bật/tắt quạt, đổi ngưỡng từng khu.
- **Bot Telegram:**
  - nhận cảnh báo;
  - các lệnh `/status` (xem trạng thái), `/fan khuA on|off` (bật/tắt quạt), `/silence` (tắt tiếng còi), `/pir on|off` (bật/tắt cảm biến chuyển động).

  Không có lệnh mở cửa kho qua chat, cố ý để an toàn.
- **MongoDB:** lưu lịch sử số đo, cảnh báo, lệnh, lượt qua cổng.

## 6. Kiến trúc

```
Tầng thiết bị   ESP32 node01 (2 khu + cổng)        ESP32-CAM cam01
                        │ MQTT qua Wi-Fi                  │ HTTP (chụp ảnh)
Tầng mạng       Mosquitto broker (trên laptop)            │
                        │                                 │
Tầng ứng dụng   Server Node.js ── MongoDB          Dịch vụ Python + OpenCV
                ├─ Dashboard web                   (lọc màu HSV tìm dải phản quang)
                └─ Bot Telegram
```

## 7. Kết quả đã đo trên mạch thật

Buổi chạy ngày 16/12, chi tiết trong [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md):

- Truyền dữ liệu 32,5 phút: mỗi khu 975/975 bản tin, mất 0 %.
- Rò gas Khu A: quạt bật sau 78–80 ms, còi kêu khi vượt ngưỡng báo động.
- Độ ẩm Khu B vượt 70 %: quạt B bật, quạt A không đổi.
- Lệnh từ xa qua Telegram: xác nhận sau 25–39 ms.
- Cổng: đúng 5/5 lượt (có áo cho vào, không áo từ chối, kho có gas từ chối ngay), ra kết quả dưới 1 s.

Ngoài ra có 20 test logic firmware và 18 test bộ giả lập chạy trên máy tính, đều đạt.

## 8. Giới hạn (nên nói khi thuyết trình)

- MQ-2 chỉ cho biết có khí dễ cháy hoặc khói, nhiều hay ít. Không đo được ppm, không phân biệt loại khí, không đo khí độc cụ thể.
- DHT11 sai số lớn (±2 °C, ±5 %).
- Áo phản quang chỉ đại diện cho đồ bảo hộ. Nhận diện bằng lọc màu nên nhạy với ánh sáng và tường trắng.
- Server chạy trên laptop; hệ thống phụ thuộc Wi-Fi 2,4 GHz.

Hướng phát triển:

- nhận diện đồ bảo hộ bằng AI (YOLO);
- cập nhật firmware qua mạng (OTA);
- cảm biến khí chuyên dụng đo ppm.

## 9. Tài liệu có sẵn cho báo cáo và slide

| Cần gì | Ở đâu |
| --- | --- |
| Dàn ý báo cáo, slide | [KHUNG-BAO-CAO.md](KHUNG-BAO-CAO.md), [KHUNG-SLIDE.md](KHUNG-SLIDE.md) |
| Số đo, hiệu chỉnh, sự cố đã gặp | [SO-LIEU-DA-CO.md](SO-LIEU-DA-CO.md) |
| Ảnh mạch thật có đánh số linh kiện | [hinh/mach-thuc-te.jpg](hinh/mach-thuc-te.jpg) |
| Sơ đồ chân ESP32, sơ đồ đấu dây | [hinh/so-do-chan-esp32.png](hinh/so-do-chan-esp32.png), [hinh/so-do-dau-day-breadboard.png](hinh/so-do-dau-day-breadboard.png) |
| Ảnh kết quả (mô hình thật cạnh dashboard) | `hinh/kq-*.jpg` |
| Ảnh dashboard, Telegram | `hinh/dashboard-*.jpg`, `hinh/telegram-*.jpg` |
| Ảnh camera ở cổng | `hinh/cam-co-ao.jpg`, `hinh/cam-khong-ao.jpg` |
| Đặc tả đầy đủ | [docs/SPEC](../docs/SPEC-he-thong-IoT-kho-hoa-chat.md) |
| Video demo (1 phút 36 giây) | [CHỜ: link Drive/YouTube] |
