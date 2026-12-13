---
title: Thuật ngữ Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/contracts/run.v1.schema.json
  - src/services/artifacts.mjs
  - src/services/template.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-13
---

# Thuật ngữ Voice Content Kit

| Thuật ngữ | Nghĩa |
|---|---|
| `contentkit` | CLI tạo dự án, chọn template, sinh nội dung và dựng Slide. |
| Template pack | Thư mục có `template.yaml`, prompt, plan ví dụ và assets tùy chọn. Kit giữ bản chụp pack trong mỗi run. |
| Run | Một lần thực hiện có ID. `run.json` giữ trạng thái và thông tin đầu ra. |
| Plan | JSON theo `slide-plan/v1`. Plan mô tả lời đọc, bố cục từng scene và metadata. |
| Checkpoint | File trung gian đã kiểm hash để `resume` có thể dùng lại. |
| `dispatch_unknown` | Kit chưa xác nhận được kết quả của lần gửi AI. Hành vi tiếp theo phụ thuộc số profile và trạng thái đã lưu. |
| Export | MP4 được công bố trong output root. Kết quả đo và hash được ghi dưới `video` trong manifest run. |
