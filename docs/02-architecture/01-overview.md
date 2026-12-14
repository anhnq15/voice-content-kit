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
last_verified: 2026-12-13
---

# Tổng quan Voice Content Kit

Voice Content Kit chạy qua CLI hoặc Node API. Kit đưa nguồn và template vào pipeline sinh plan, sau đó dùng plan để dựng Slide. Lượt dựng từ plan có sẵn đi vào media pipeline trực tiếp.

```mermaid
flowchart LR
  Caller["CLI hoặc Node API"] --> Generation["Pipeline generate"]
  Caller --> Video["Pipeline video"]
  Generation --> Gateway["AI gateway"]
  Generation --> Artifact["Artifact và checkpoint"]
  Generation --> Video
  Video --> Media["VieNeu, captions, Remotion"]
  Video --> Artifact
```

| Thành phần | Vai trò | Căn cứ |
|---|---|---|
| CLI và Node API | Nhận tham số, chọn config và đưa yêu cầu vào pipeline. | [CLI](../../src/app/cli.mjs) · [Node API](../../src/app/index.mjs) |
| Pipeline generate | Đọc nguồn, nạp template, gọi Gateway qua adapter và commit plan đã validate. | [Pipeline generate](../../src/pipeline/generate.mjs) |
| Pipeline video | Dựng giọng, timing, caption, render và kiểm MP4. | [Pipeline video](../../src/pipeline/video.mjs) · [Renderer](../../runtime/render.mjs) |
| Artifact store | Giữ bản chụp nguồn và template, trạng thái run và checkpoint dùng cho phục hồi. | [Artifact store](../../src/services/artifacts.mjs) |

Đường đi của từng lần chạy nằm trong [luồng dữ liệu](03-data-flow.md).
