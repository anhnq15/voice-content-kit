---
title: Tài liệu Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - package.json
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/config/index.mjs
  - scripts/setup-contentkit-ubuntu.sh
last_verified: 2026-12-13
---

# Tài liệu Voice Content Kit

## Dành cho người phát triển

| Mục chuẩn | File sử dụng |
|---|---|
| [01-setup/getting-started.md](01-setup/getting-started.md) | Tạo project và kiểm template từ mã nguồn. |
| [01-setup/environment.md](01-setup/environment.md) | Override, token và cache. |
| [02-architecture/overview.md](02-architecture/overview.md) | CLI, pipeline, media và kho artifact. |
| [02-architecture/features.md](02-architecture/features.md) | Lệnh CLI và Node API. |
| [02-architecture/data-flow.md](02-architecture/data-flow.md) | Từ nguồn và plan tới MP4. |
| [02-architecture/limits.md](02-architecture/limits.md) | Kích thước file, prompt và timeout. |
| [05-troubleshooting/README.md](05-troubleshooting/README.md) và [error-codes.md](05-troubleshooting/error-codes.md) | Phân loại triệu chứng và cách tra lỗi. |
| Thuật ngữ | [Glossary](glossary.md) giải thích run, plan, checkpoint và artifact. |

## Dành cho người cài đặt và vận hành

| Mục chuẩn | File sử dụng |
|---|---|
| Setup từ bản phát hành | [Cài bằng archive](01-setup/install-release.md) hướng dẫn kiểm checksum và cài package. |
| Cấu hình sau khi cài | [Gateway](01-setup/configure-gateway.md) cho sinh nội dung. [Media](01-setup/prepare-media.md) cho render Slide. |
| Setup theo host | [Ubuntu](01-setup/ubuntu-server.md) và [Windows](01-setup/windows.md) giữ hướng dẫn cài theo từng hệ điều hành. |

Repo có các script build và setup thủ công. Checkout hiện chưa cung cấp pipeline deploy, cấu hình monitoring hoặc hướng dẫn theo vai trò cho CLI.

## Tài liệu khác

| Khi cần | Đọc ở đâu |
|---|---|
| Tra hợp đồng Content Studio, thiết kế portable kit hoặc chính sách cleanup | [specs/](specs/README.md) dẫn tới tài liệu thiết kế tương ứng. |
| Tra phần đã nghiệm thu, các mốc M0–M4 và lộ trình tiếp theo | [implementation/](implementation/README.md) dẫn tới trạng thái, kế hoạch và bằng chứng theo mốc. |
| Đối chiếu đánh giá trước khi tách kit | [reviews/](reviews/README.md) dẫn tới báo cáo review lịch sử. |

Archive npm chỉ mang theo một số trang cài đặt. Dùng checkout để mở trọn mục lục này.
