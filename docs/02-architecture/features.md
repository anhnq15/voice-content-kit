---
title: Tính năng Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/config/index.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-13
---

# Tính năng Voice Content Kit

| Điểm vào | Việc thực hiện | Nguồn |
|---|---|---|
| `contentkit init` | Tạo config mẫu, input root và pack chỉnh sửa được. | [CLI](../../src/app/cli.mjs) |
| `contentkit doctor` | Kiểm template, Gateway và điều kiện media trên máy hiện tại. | [CLI](../../src/app/cli.mjs) |
| `contentkit templates list` và `templates check` | Liệt kê pack đã tìm thấy hoặc kiểm manifest và asset của một pack. | [CLI](../../src/app/cli.mjs) |
| `contentkit generate` | Đọc một nguồn và lưu plan, script cùng metadata qua Gateway được chọn. | [CLI](../../src/app/cli.mjs) |
| `contentkit render` | Render Slide bằng plan có sẵn hoặc run đã sinh. | [CLI](../../src/app/cli.mjs) |
| `contentkit run` | Sinh nội dung rồi render trong cùng một run. | [CLI](../../src/app/cli.mjs) |
| `contentkit status` và `resume` | Đọc trạng thái theo run ID và tiếp tục từ checkpoint còn hợp lệ. | [CLI](../../src/app/cli.mjs) |
| `createApp` và các adapter legacy | API Node cho caller tích hợp và nối thử Voice UI/scheduler cũ theo từng workspace. | [Node API](../../src/app/index.mjs) |

Media hiện dùng renderer Slide. Caption có chế độ theo đoạn, theo từ khi cấu hình Whisper, hoặc tắt hiển thị. Profile giọng lấy theo cấu hình hoặc audio tham chiếu theo run. [Pipeline video](../../src/pipeline/video.mjs)
