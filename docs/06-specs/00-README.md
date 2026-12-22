---
title: Đặc tả Voice Content Kit
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/06-specs/02-cleanup-policy.md
  - docs/06-specs/03-portable-kit-design.md
last_verified: 2026-12-14
---

# Đặc tả Voice Content Kit

Tra quy tắc đọc nguồn, dedup, failover, render và dọn artifact của Voice Kit.

1. [Voice Kit V1](01-voice-kit-v1.md). Hợp đồng nguồn, AI, media và artifact trong luồng Content Studio.
2. [Chính sách cleanup](02-cleanup-policy.md). Điều kiện dọn và thời hạn giữ file trên máy render.
3. [Thiết kế portable kit](03-portable-kit-design.md). Ranh giới service, template và artifact từ đợt tách kit.

[Theo dõi triển khai](../07-implementation/00-README.md) ghi task còn mở, merge SHA và nơi tra hồ sơ đã nghiệm thu.

## V19 · Kế hoạch tích hợp Studio ngày 22/12/2026

[Kiểm profile, xem trước nguồn và nghiên cứu tức thời](../07-implementation/05-tasks/05-V19.md) thuộc R2. Bản fd43bbf có trong gói đang chạy trên anhnq-sv. Studio báo cấu hình giọng và quyền chạy AI sẵn sàng.
