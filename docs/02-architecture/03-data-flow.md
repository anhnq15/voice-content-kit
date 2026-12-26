---
title: Luồng nguồn, plan và MP4
type: explanation
audience: [dev]
sources:
  - src/app/cli.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/artifacts.mjs
  - src/services/source.mjs
  - src/adapters/ai.mjs
  - src/services/history-store.mjs
  - src/services/host-lock.mjs
  - src/services/cleanup.mjs
last_verified: 2026-12-26
---

# Luồng nguồn, plan và MP4

## Sinh plan

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Gen as Pipeline generate
  participant Source as SourceService
  participant Hist as Lịch sử SQLite
  participant GW as AI gateway
  participant Store as Artifact store
  CLI->>Gen: Request và template
  Gen->>Source: Đọc và chuẩn hóa nguồn
  Gen->>Hist: Giữ chỗ chống trùng
  Gen->>Store: Lưu bản chụp nguồn và pack
  Gen->>GW: Gửi prompt theo profile
  GW-->>Gen: JSON hoặc SSE
  Gen->>Store: Commit plan và metadata khi hợp lệ
```

| Bước | Dữ liệu | Trường hợp lỗi | Căn cứ |
|---|---|---|---|
| Đọc nguồn | Text, Markdown, file hoặc URL thành văn bản chuẩn hóa. | URL hoặc file ngoài phạm vi cho phép bị từ chối. | [SourceService](../../src/services/source.mjs) |
| Chống trùng | Khoá gồm nguồn, template, ngôn ngữ và lựa chọn Chibi. | Lượt trùng trả `skipped` và không gọi AI. | [History store](../../src/services/history-store.mjs) |
| Gọi AI | Prompt theo template và profile; xử lý JSON/SSE. | Mất phản hồi thì run chuyển sang `dispatch_unknown` và kit không chuyển profile. Lỗi đã xác nhận và nằm trong `ai.failoverAllowlist` thì kit thử profile tiếp theo. | [AI adapter](../../src/adapters/ai.mjs) · [Generate](../../src/pipeline/generate.mjs) |
| Lưu plan | `plan.json`, `script.md` và `metadata.json`. | Schema hoặc asset reference sai sẽ chặn commit plan. | [Artifact store](../../src/services/artifacts.mjs) |

## Dựng video

Slide, HTML Tour, Frame và Ads đi qua cùng các bước dưới đây, chỉ khác renderer.

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Video as Pipeline video
  participant Store as Artifact store
  participant Lock as Khoá máy dựng
  participant Media as Media services
  CLI->>Video: Run ID hoặc plan
  Video->>Store: Kiểm snapshot và checkpoint
  Video->>Lock: Lấy khoá
  Video->>Media: TTS, timeline, caption, render
  Media-->>Video: MP4 và kết quả đo
  Video->>Store: Lưu trạng thái, hash và manifest
  Video->>Lock: Nhả khoá
```

Pipeline đo timing từ WAV đã chuẩn hóa và chỉ dùng lại checkpoint khi dữ liệu còn khớp. Nếu render dở, manifest giữ thông tin resume. Khi media hợp lệ, MP4 được công bố vào output root. [Pipeline video](../../src/pipeline/video.mjs)

## Dọn sau khi bàn giao

1. Publisher phát hành receipt ghi trạng thái từng đích đăng.
2. `cleanup` kiểm receipt, ID artifact, hash và khoá đang giữ artifact.
3. Kit ghi nhật ký, xoá file thuộc run, rồi chuyển run sang `cleaned`.
4. Lịch sử chống trùng vẫn còn, nên nguồn cũ không bị dựng lại ngoài ý muốn.

Nếu bị ngắt ở bước 3, lần chạy sau đọc nhật ký và làm tiếp. [Cleanup](../../src/services/cleanup.mjs)
