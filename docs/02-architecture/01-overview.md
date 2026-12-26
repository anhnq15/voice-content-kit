---
title: Tổng quan Voice Content Kit
type: explanation
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/artifacts.mjs
  - runtime/render.mjs
  - src/services/source.mjs
  - src/services/history-store.mjs
  - src/services/host-lock.mjs
  - src/services/cleanup.mjs
last_verified: 2026-12-26
---

# Tổng quan Voice Content Kit

Voice Content Kit chạy qua CLI hoặc Node API. Kit chụp nguồn, giữ chỗ chống trùng, gọi AI qua Gateway để sinh plan, rồi dựng plan thành MP4. Content Studio gọi cùng CLI và nhận kết quả JSON. Lượt dựng từ plan có sẵn bỏ qua bước gọi AI.

```mermaid
flowchart LR
  Caller["CLI, Node API hoặc Studio"] --> Source["Thu thập nguồn"]
  Caller --> Generation["Pipeline generate"]
  Caller --> Video["Pipeline video"]
  Caller --> Cleanup["Dọn dữ liệu"]
  Source --> Generation
  Generation --> History["Lịch sử SQLite"]
  Generation --> Gateway["AI gateway"]
  Generation --> Video
  Video --> Lock["Khoá máy dựng"]
  Video --> Media["VieNeu, Whisper, Remotion, FFmpeg"]
  Video --> Artifact["Run, checkpoint và artifact"]
  Generation --> Artifact
  Cleanup --> Artifact
  Cleanup --> History
```

| Thành phần | Vai trò | Căn cứ |
|---|---|---|
| CLI và Node API | Nhận tham số, chọn config và đưa yêu cầu vào pipeline. | [CLI](../../src/app/cli.mjs) · [Node API](../../src/app/index.mjs) |
| Thu thập nguồn | Đọc file, URL, RSS và các collector, chặn địa chỉ nội bộ, rồi lưu snapshot. Bước này không gọi AI. | [SourceService](../../src/services/source.mjs) |
| Lịch sử SQLite | Giữ chỗ nguồn trước khi gọi AI để 2 lượt không làm cùng một nội dung. | [History store](../../src/services/history-store.mjs) |
| Pipeline generate | Nạp template, gọi Gateway, đối soát lượt gửi và lưu plan đã qua schema. | [Pipeline generate](../../src/pipeline/generate.mjs) |
| Khoá máy dựng | Bảo đảm mỗi máy chỉ dựng 1 video tại một thời điểm. Khoá chỉ hỗ trợ Linux và macOS. | [Host lock](../../src/services/host-lock.mjs) |
| Pipeline video | Tạo giọng, đo timing, tạo phụ đề, render bằng 1 trong 4 renderer và kiểm MP4. | [Pipeline video](../../src/pipeline/video.mjs) · [Renderer](../../runtime/render.mjs) |
| Run và artifact | Giữ bản chụp nguồn và template, trạng thái, checkpoint và manifest có hash. | [Artifact store](../../src/services/artifacts.mjs) |
| Dọn dữ liệu | Kiểm receipt, quyền sở hữu file và khoá đang giữ trước khi xoá. Lịch sử chống trùng được giữ lại. | [Cleanup](../../src/services/cleanup.mjs) |

Gateway giữ tài khoản và thông tin đăng nhập của các nhà cung cấp AI. Studio giữ bài viết, lịch dựng và bước duyệt. Publisher đăng bài và phát hành receipt.

Đường đi của từng lần chạy nằm trong [luồng dữ liệu](03-data-flow.md).
