---
title: Kiến trúc Voice Content Kit
type: reference
audience: [dev]
sources:
  - src/app/index.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-26
---

# Kiến trúc Voice Content Kit

- [Tổng quan](01-overview.md) giải thích các thành phần và ranh giới với Gateway, Studio.
- [Tính năng](02-features.md) tra 24 lệnh CLI, 4 loại video và Node API.
- [Luồng dữ liệu](03-data-flow.md) lần từ nguồn và plan tới MP4, rồi tới bước dọn.
- [Giới hạn](04-limits.md) ghi trần dữ liệu, request, số lần sửa plan và timeout.
- [Bố cục và hình ảnh khi dựng video](05-video-layout.md) ghi vùng Chibi, nhịp timeline, font và ảnh mẫu.
