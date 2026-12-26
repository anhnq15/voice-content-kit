---
title: Chuyển thư viện Frame sang Voice Content Kit
type: reference
audience: [dev]
sources:
  - src/services/media/frame-library.mjs
  - runtime/frame-library-clock.js
  - templates/frame-library
last_verified: 2026-12-26
---

# Chuyển thư viện Frame sang Voice Content Kit

Nguồn đối chiếu là thư mục `my-ai-news-video/templates/frame/` ở commit `87f26b2` của `create-video-from-md`. Có 28 template. Voice Content Kit sở hữu pack được chuyển, luồng sinh plan và renderer. Studio gửi lựa chọn template cùng tùy chọn trình bày của từng job. Gateway tiếp tục nhận yêu cầu sinh nội dung. Publisher tiếp tục nhận MP4 và metadata qua hợp đồng bàn giao.

## Cấu hình mỗi lần sinh nội dung

Ví dụ lựa chọn cho một job Frame:

```yaml
template: frame-compare-a-b
presentation:
  chibi: false
```

`template` chọn pack. `presentation.chibi` chọn cách trình bày cho lần sinh này. Khi không truyền tùy chọn, dùng mặc định của pack. Bật Chibi cần pack có quy tắc bố cục và bộ pose tương thích. Tắt Chibi bỏ các yêu cầu về pose và động tác khỏi prompt, đồng thời bỏ lớp nhân vật khỏi bố cục xuất video. Nếu pack chỉ hỗ trợ một chế độ, trả lỗi trước khi gọi AI. Lưu chế độ đã chọn cùng snapshot của run để render và resume dùng lại đúng cấu hình.

Hợp đồng chung giữ nguồn, ngôn ngữ, giọng, template và tùy chọn trình bày. Pack giữ prompt, schema nội dung và renderer riêng. Frame dùng các cảnh HTML/CSS và có template cần timeline JavaScript. HTML Tour dùng trang HTML/CSS cùng camera và vùng nhấn. Slide dùng composition React/Remotion với plan Slide. Cấu hình chung không ép các renderer dùng một schema cảnh.

## Phạm vi chuyển Frame

- Giữ ID template nguồn để lịch và cấu hình có thể chọn đúng pack. Đóng gói prompt, dữ liệu mẫu, bảng tham số, layout, phụ thuộc và giấy phép cùng phiên bản pack. Phần pack đã chuyển chạy được với checkout Voice Content Kit độc lập.
- Tách nội dung mà AI sinh theo schema của từng template khỏi mã, HTML, CSS và asset của pack. Ví dụ Compare A/B có dữ liệu của hai vế và lời diễn giải. Các mốc theo audio được tính từ lời đọc đã đo.
- Danh mục nguồn có chín template dùng composition con và sáu template có GSAP ở trang gốc hoặc lớp presenter mà không dùng composition con. Nhiều mẫu còn dùng CSS animation, CDN hoặc font từ mạng. Kit đóng gói tài nguyên này vào pack và tua GSAP cùng CSS animation theo từng frame, như mục [Cách render](#cách-render) mô tả.

## Bằng chứng hoàn tất

Kiểm cả 28 ID trong danh mục, rồi chạy luồng từ sinh plan tới MP4 với đầu vào đại diện cho từng template. Kiểm trình bày có và không có Chibi với các pack hỗ trợ cả hai. Đối chiếu layout, chuyển động theo phương án đã chọn, tài nguyên offline, timing lời đọc, phụ đề và khôi phục run từ snapshot.

## Cách dùng sau khi chuyển

Voice Content Kit cài sẵn danh mục dưới `templates/frame-library`. `contentkit templates list` liệt kê các ID nguồn. Với template riêng trùng ID và phiên bản, cấu hình đã cài tiếp tục chọn pack riêng. Dùng `--template-path` khi cần chỉ rõ thư mục pack.

```sh
contentkit run --template frame-compare-a-b --chibi false --text "So sánh hai phương án triển khai"
contentkit render --run-id RUN_ID
contentkit resume --run-id RUN_ID
```

API nhận `presentation.chibi` trong request `generate` hoặc `run`, và trong lựa chọn template của `renderPlan`. Năm biến thể Compare A/B, `frame-ads-chibi` và pack `frame-chibi` mặc định bật Chibi và cho phép tắt. 22 pack Frame còn lại dùng bố cục thường. Luồng tạo run lưu chế độ đã chọn vào `run.json` và snapshot ảnh tham chiếu để render và resume dùng cùng nhân vật. Với chính sách dedup mặc định, hai lựa chọn Bật/Tắt của mẫu hỗ trợ Chibi và các bộ nhân vật riêng được xét theo presentation.

## Cách render

- Kit kiểm `scenes[].data` theo schema nằm trong từng pack. Layout đọc trường dữ liệu theo binding của pack. Compare A/B dùng danh sách đoạn lời đọc kèm pose khi bật Chibi. Kit xác định vị trí đổi pose từ mốc phụ đề theo từ nếu có và phân bổ theo lời đọc trên WAV đã đo ở chế độ phụ đề theo đoạn.
- Kit nạp composition con vào layout của cảnh, seek GSAP và CSS animation theo tiến độ cửa sổ lời đọc, và chụp từng frame Chromium qua Remotion. Chrome đọc font, CSS tiện ích và asset từ dữ liệu cục bộ. Renderer dùng phụ đề đã sinh của run. Pack Product Promo 30s dùng nhạc và hiệu ứng âm thanh đã đóng gói, với mốc hiệu ứng quy đổi theo thời lượng cảnh.
- Các layout gốc có nguồn A-roll giữ bố cục và animation với nền nội bộ. Video mẫu nhúng bên ngoài hoặc placeholder video do hệ thống cũ cung cấp không có trong pack. Warm Grain dùng họa tiết tạo bằng CSS. Font web đã đóng gói các subset Latin, Latin Extended và tiếng Việt.

`npm run test:frame-library` dùng gateway và giọng fixture để kiểm cả danh mục, thời lượng MP4, mốc phụ đề, hai chế độ của năm pack Compare A/B và khôi phục render từ snapshot.

Kiểm thử migration trên macOS đã qua 33 lượt sinh plan và xuất MP4 với fixture. Kiểm tra Chromium riêng đã mở và tua 28 layout khi chặn HTTP ngoài máy, với 0 yêu cầu HTTP ngoài máy. Tarball cài độc lập đã liệt kê đủ danh mục và sinh plan Compare A/B với Chibi tắt qua CLI.
