---
title: M4 · Tích hợp thử với Voice UI và scheduler
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M4 · Tích hợp thử với Voice UI và scheduler

Gói Node cung cấp `createVoiceUiBridge`, `readLegacyContent`, `resolveLegacyFrameTemplate` và `createSchedulerExporter` từ entry point chính. Trạng thái nghiệm thu hiện tại là adapter Slide qua fixture HTTP và media thật, đọc artifact legacy và bàn giao MP4 qua scheduler fixture. Rollout vào Voice UI đang chạy và parity media của các mode cũ vẫn mở.

## Nối adapter Slide vào workspace thử

Tạo một bridge cho một workspace, dùng cấu hình của kit và root dữ liệu thử. `isEnabled` đọc cờ phía server ở mỗi lần nhận job. `template` là ID hoặc `id@version` từ cấu hình workspace. Cấu hình template, profile giọng, caption và gateway cần khớp lựa chọn mà workspace thử công bố.

- Trong nhánh `POST /pipeline`, dùng `contentPathFrom` của host để lấy slug, sau các nhánh nghiên cứu, repo và mode riêng. Gọi `tryStart({ mode, language, slug, source, sourceSummary, eligible })` trước khi ghi `input.txt`. Trả JSON mà adapter nhận nếu có. Nếu kết quả là `null`, tiếp tục qua handler hiện có.
- `source` là `{ kind, value }` từ dữ liệu người dùng đã chuẩn hóa, với `kind` là `text`, `topic` hoặc `url`. Đặt `eligible` cho request Slide tiếng Việt có text hoặc URL mới và cấu hình trùng profile/resolution/caption của workspace thử. Request chọn CLI, resolution, kiểu caption hoặc workflow mà cấu hình thử chưa khớp đi qua handler cũ. Manual, các route batch và nội dung cũ giữ engine cũ trong thử nghiệm.
- Đưa sự kiện `log` vào `pushLog('pipeline', data.line)` để `/logs` có thể replay. Thêm `bridge.running()` vào số job của section `pipeline` trong snapshot và khi phát `status` hoặc `done` tổng hợp. Gọi `bridge.stop(section)` trong `POST /stop` và cộng số job dừng theo contract của route hiện tại.
- Gọi `await bridge.serveVideo(req, res, url)` ở đầu nhánh `GET /frame-video`, trước đường dẫn Frame cũ. Trả về ngay khi hàm trả `true`. Bridge dùng đúng slug của job đã hoàn tất và hỗ trợ HTTP Range và `download=1`. Bản đồ preview trong tiến trình phục vụ reconnect SSE, cần được khôi phục từ run manifest nếu host muốn giữ các URL này qua lần restart.
- Khi nối vào HTML hiện có, lọc `PIPELINE_RESULT` theo `window.__pipelineSlug` trước khi cập nhật card chung, kể cả nhánh lỗi và nhánh Studio. Replay fixture Studio và MP4 cùng nhau trước khi thử hai job với các slug khác nhau.

Tắt cờ thử trong lúc có job đang chạy sẽ đổi engine của job đến sau. Các job đã được bridge nhận vẫn cập nhật SSE, hỗ trợ dừng và phục vụ preview. Host Voice UI còn cần được nối trong môi trường staging thử.

Chạy `node scripts/check-m4-slide.mjs /path/to/media-config.yaml` để kiểm từ bridge qua core với gateway giả, VieNeu và Remotion. Lần thử tạo MP4 H.264 1080×1920, 30 fps và AAC 48 kHz. Phần hình dài 11,333333 giây, phần tiếng dài 11,333 giây. Khi tắt cờ trong lúc run đang chạy, job mới quay về đường legacy và job đã nhận trả HTTP 206 với byte đầu của MP4.

## Đọc nội dung legacy

`readLegacyContent(contentsDir, { mode, date, slug, language })` đọc từ `public/contents` của workspace được chỉ định. `date` có dạng `YYYY/MM/DD`. Các mode có mapping hiện tại gồm Slide, Frame, Tour, Ads và Manim. Kết quả trả đường dẫn tương đối của artifact, metadata và JSON plan với cấu trúc theo từng mode. Biến thể `en` dùng hậu tố ngay sau đoạn tên đầu tiên, ví dụ `html-tour.en.config.json` và `title.en.tour.md`. Chưa có migration ghi dữ liệu.

`resolveLegacyFrameTemplate(templateRoot, id)` chụp manifest, HTML entry, composition, script và stylesheet cục bộ được tham chiếu trực tiếp, cùng cây `assets`. Adapter dùng asset của pack hiện tại trước và ghi lại manifest của các pack theo `assetTemplate` khi cần. URL script hoặc stylesheet được ánh xạ qua `vendor` sang asset cục bộ đã đóng gói. Pack Frame Chibi giữ rule tắt outro. Hash thay đổi khi asset thay đổi. Bước nối này chuẩn bị input cho một renderer Frame độc lập. Nghiệm thu Frame offline, readability, trộn âm, rule outro, hủy render và parity hình/tiếng theo mốc chuyển cảnh vẫn mở. Tour, Ads và các mode riêng cũng cần fixture media trước khi đổi engine.

`node scripts/check-m4-frame-baseline.mjs` dựng bản tham chiếu bằng renderer legacy trong checkout bóng với Chromium offline, input tổng hợp và đích MP4 tạm. Cả hai mẫu cho H.264 720×1280 và AAC. Frame thường có outro, track hình dài 3,967 giây và track tiếng dài 3,969 giây. Frame dùng rule Chibi có track hình dài 2,933 giây và track tiếng dài 2,922 giây. Màu ở hai cảnh lần lượt là RGB `[23,52,83]` và `[161,33,51]`. Các số này thuộc fixture tham chiếu và sẽ dùng để đối chiếu khi nối renderer Frame mới.

## Bàn giao MP4 qua scheduler fixture

`createSchedulerExporter({ runsDir, workspace, scheduler })` trả hàm export theo run ID. `workspace` cung cấp `id`, `root` và `isEnabled()` riêng cho export. `scheduler` cung cấp `loadJobs()` và `findTitle({ contentsDir, videoName, videoModifiedAt })`. Dùng đúng trình tra cứu legacy để trả đường dẫn title tuyệt đối, hoặc `null` nếu thiếu. Chỉ định `{ date, slug }` khi gọi exporter. `date` dùng ngày nội dung, `slug` có thể bỏ qua để lấy từ title.

Exporter lấy MP4 từ checkpoint của run đã hoàn tất và kiểm hash của metadata lẫn MP4. Reservation giữ basename, slug tra cứu, ngày và mtime. Exporter đăng ký đích theo workspace, xác thực `title*.md` qua lookup legacy trước, rồi công bố MP4 bằng hard link cùng filesystem. Cách công bố này có tính nguyên tử như rename và báo xung đột nếu một tiến trình khác đã tạo basename. Lần gọi lại xác nhận các byte và mtime trước khi chấp nhận artifact đã có. Publisher tiếp tục thuộc scheduler. Nhánh export của kit hiện nhận run Slide tiếng Việt. Ca tiếng Anh dùng video và title legacy trong fixture để kiểm tra lookup và giữ lịch cũ.

```sh
npm test
node scripts/check-m4-scheduler.mjs
```

Bài thứ hai cần checkout video baseline và FFmpeg. Có thể đặt `M0_VIDEO_BASELINE` nếu checkout nằm nơi khác. Script tạo MP4 thử và dùng `JobStore` tạm. Nó chạy script đề xuất lịch qua HTTP loopback với cổng thử được cấp tự động, gọi bốn publisher giả và dọn toàn bộ dữ liệu khi xong. Fixture kiểm tra hai bản render trùng slug khác ngày, giữ job `scheduled` và `uncertain`, hai exporter đồng thời, tiến trình chết sau ghi title, khôi phục reservation khi đã thấy MP4, giữ mtime khi gọi lại và payload `postNow: false`.

Nghiệm thu mặc định của M4 còn cần chạy A–Z trên workspace staging dùng host Voice UI thật, bật lại sau rollback khi có job đang chạy, và đối chiếu media cho từng mode. Fixture scheduler chỉ xác nhận hợp đồng bàn giao và payload. Lịch 17:30 chưa được bật export.
