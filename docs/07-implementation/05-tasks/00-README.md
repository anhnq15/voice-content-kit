---
title: Task còn mở
type: reference
audience: [dev]
sources:
  - docs/07-implementation/02-status.md
last_verified: 2026-12-26
---

# Task còn mở

Code của các task dưới đây đã merge vào `main`. Mỗi task còn ít nhất một bước kiểm trên máy hoặc tài khoản thật.

| Task | Việc còn lại |
|---|---|
| [Khôi phục giao diện video theo Voice UI gốc và đồng bộ Chibi](02-ui-parity-and-chibi.md) | Render qua Studio thật theo bước 3 của Task 5.1. Merge ở `78a0b2e`. |
| [Mở rộng mẫu video theo Voice UI gốc](01-video-template-parity.md) | Render thử các lựa chọn Slide mới trên `anhnq-sv` và qua Studio thật. |
| [V17. Phiên bản nội dung cho Content Studio](03-V17.md) | Đã kiểm bằng fixture và merge ở `1e298ba`. Chưa ghi kết quả trên máy đích. |
| [V18. Ràng buộc tài khoản AI](04-V18.md) | Kiểm chuyển tài khoản với provider thật. |
| [V19. Kiểm profile, xem trước nguồn và nghiên cứu tức thời](05-V19.md) | Kiểm chuyển tài khoản AI thật, và khôi phục đồng thời file media, profile và DB. |
| [V20. Gom tín hiệu xu hướng](06-V20.md) | Kiểm bằng fixture trên nhánh `sdd/V20`. Chưa merge, chưa gọi nguồn thật. |
| [V21. Skill trend-research và phân tích xu hướng](07-V21.md) | Kiểm bằng Gateway giả trên nhánh `sdd/V21`. Chưa merge, chưa chạy với Gateway và provider thật. |
| [V22. Xếp hạng bài theo điểm xu hướng](08-V22.md) | Kiểm bằng fixture trên nhánh `sdd/V22`. Chưa merge, chưa chạy với feed và provider thật. |

Các task đã xong nằm trong [hồ sơ đã nghiệm thu](../06-archive/00-README.md). [Trạng thái và merge SHA](../02-status.md) ghi kết quả, môi trường và bằng chứng kiểm thử.
