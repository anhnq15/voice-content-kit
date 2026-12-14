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

## Thứ tự đọc

1. [Cài đặt và chạy thử](01-setup/00-README.md). Cài công cụ, kiểm chạy lần đầu và cấu hình theo môi trường.
2. [Kiến trúc và tính năng](02-architecture/00-README.md). Đọc tổng quan trước, sau đó tra tính năng, luồng và giới hạn có trong repo.
3. [Đặc tả nghiệp vụ](06-specs/00-README.md). Tra quy tắc, trạng thái và hợp đồng theo từng năng lực.
4. [Xử lý sự cố](05-troubleshooting/00-README.md). Xác định nhóm lỗi trước khi tra thông báo và cách kiểm cụ thể.
5. [Theo dõi triển khai](07-implementation/00-README.md). Tra lộ trình đang mở, bằng chứng nghiệm thu và hồ sơ SDD đã lưu.
6. [Review thiết kế](08-reviews/00-README.md). Tra báo cáo đã dùng để thẩm định các quyết định thiết kế.

## Dành cho người phát triển

| Mục chuẩn | File sử dụng |
|---|---|
| [01-setup/01-getting-started.md](01-setup/01-getting-started.md) | Tạo project và kiểm template từ mã nguồn. |
| [01-setup/02-environment.md](01-setup/02-environment.md) | Override, token và cache. |
| [02-architecture/01-overview.md](02-architecture/01-overview.md) | CLI, pipeline, media và kho artifact. |
| [02-architecture/02-features.md](02-architecture/02-features.md) | Lệnh CLI và Node API. |
| [02-architecture/03-data-flow.md](02-architecture/03-data-flow.md) | Từ nguồn và plan tới MP4. |
| [02-architecture/04-limits.md](02-architecture/04-limits.md) | Kích thước file, prompt và timeout. |
| [05-troubleshooting/00-README.md](05-troubleshooting/00-README.md) và [error-codes.md](05-troubleshooting/01-error-codes.md) | Phân loại triệu chứng và cách tra lỗi. |
| Thuật ngữ | [Glossary](glossary.md) giải thích run, plan, checkpoint và artifact. |

## Dành cho người cài đặt và vận hành

| Mục chuẩn | File sử dụng |
|---|---|
| Setup từ bản phát hành | [Cài bằng archive](01-setup/05-install-release.md) hướng dẫn kiểm checksum và cài package. |
| Cấu hình sau khi cài | [Gateway](01-setup/03-configure-gateway.md) cho sinh nội dung. [Media](01-setup/04-prepare-media.md) cho Slide và HTML Tour, kèm hướng dẫn template chibi. |
| Setup theo host | [Ubuntu](01-setup/06-ubuntu-server.md) và [Windows](01-setup/07-windows.md) giữ hướng dẫn cài theo từng hệ điều hành. |

Repo có các script build và setup thủ công. Checkout hiện chưa cung cấp pipeline deploy, cấu hình monitoring hoặc hướng dẫn theo vai trò cho CLI.

## Tài liệu khác

| Khi cần | Đọc ở đâu |
|---|---|
| Tra hợp đồng Content Studio, thiết kế portable kit hoặc chính sách cleanup | [Đặc tả nghiệp vụ](06-specs/00-README.md) dẫn tới tài liệu thiết kế tương ứng. |
| Tra phần đã nghiệm thu, các mốc M0–M4 và lộ trình tiếp theo | [Theo dõi triển khai](07-implementation/00-README.md) dẫn tới trạng thái, kế hoạch và bằng chứng theo mốc. |
| Đối chiếu đánh giá trước khi tách kit | [Review thiết kế](08-reviews/00-README.md) dẫn tới báo cáo review lịch sử. |

Archive npm chỉ mang theo một số trang cài đặt. Dùng checkout để mở trọn mục lục này.
