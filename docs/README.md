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
  - scripts/deploy-studio-server.sh
last_verified: 2026-12-26
---

# Tài liệu Voice Content Kit

## Thứ tự đọc

1. [Cài đặt và chạy thử](01-setup/00-README.md). Cài công cụ, kiểm chạy lần đầu và cấu hình theo môi trường.
2. [Kiến trúc và tính năng](02-architecture/00-README.md). Đọc tổng quan trước, sau đó tra tính năng, luồng và giới hạn có trong repo.
3. [Vận hành](04-operations/00-README.md). Triển khai, thu thập nguồn, dọn dữ liệu và sao lưu.
4. [Đặc tả nghiệp vụ](06-specs/00-README.md). Tra quy tắc, trạng thái và hợp đồng theo từng năng lực.
5. [Xử lý sự cố](05-troubleshooting/00-README.md). Xác định nhóm lỗi trước khi tra thông báo và cách kiểm cụ thể.
6. [Theo dõi triển khai](07-implementation/00-README.md). Tra lộ trình đang mở, bằng chứng nghiệm thu và hồ sơ SDD đã lưu.
7. [Review thiết kế](08-reviews/00-README.md). Tra báo cáo đã dùng để thẩm định các quyết định thiết kế.

## Dành cho người phát triển

| Mục chuẩn | File sử dụng |
|---|---|
| [01-setup/01-getting-started.md](01-setup/01-getting-started.md) | Tạo project và kiểm template từ mã nguồn. |
| [01-setup/02-environment.md](01-setup/02-environment.md) | Gateway, token, cache, thư mục trạng thái và khoá máy dựng. |
| [01-setup/08-config-reference.md](01-setup/08-config-reference.md) | Mọi khoá của `contentkit.yaml`. |
| [02-architecture/01-overview.md](02-architecture/01-overview.md) | Các thành phần từ thu thập nguồn tới dọn dữ liệu. |
| [02-architecture/02-features.md](02-architecture/02-features.md) | 24 lệnh CLI, 4 loại video và Node API. |
| [02-architecture/03-data-flow.md](02-architecture/03-data-flow.md) | Từ nguồn và plan tới MP4, rồi tới bước dọn. |
| [02-architecture/04-limits.md](02-architecture/04-limits.md) | Kích thước file, prompt, số lần sửa plan và timeout. |
| [02-architecture/05-video-layout.md](02-architecture/05-video-layout.md) | Vùng Chibi, nhịp timeline, font và ảnh mẫu. |
| [05-troubleshooting/00-README.md](05-troubleshooting/00-README.md) và [error-codes.md](05-troubleshooting/01-error-codes.md) | Phân loại triệu chứng và cách tra lỗi. |
| Thuật ngữ | [Glossary](glossary.md) giải thích run, plan, checkpoint và artifact. |

## Dành cho người cài đặt và vận hành

| Mục chuẩn | File sử dụng |
|---|---|
| Setup từ bản phát hành | [Cài bằng archive](01-setup/05-install-release.md) hướng dẫn kiểm checksum và cài package. |
| Cấu hình sau khi cài | [Gateway](01-setup/03-configure-gateway.md) cho sinh nội dung. [Media](01-setup/04-prepare-media.md) cho Slide, HTML Tour, Frame và Ads, kèm hướng dẫn template Chibi. |
| Setup theo host | [Ubuntu](01-setup/06-ubuntu-server.md) và [Windows](01-setup/07-windows.md) giữ hướng dẫn cài theo từng hệ điều hành. Windows chỉ đóng gói và sinh nội dung. |
| Triển khai | [Triển khai và quay lui](04-operations/01-deploy-rollback.md) hướng dẫn cập nhật máy Studio. |
| Nguồn | [Thu thập nguồn](04-operations/02-collect-sources.md) hướng dẫn RSS, GitHub Trending và tin tức. |
| Ổ đĩa và sao lưu | [Dọn dữ liệu và sao lưu](04-operations/03-cleanup-backup.md) hướng dẫn chọn lệnh dọn và sao lưu SQLite. |

Repo có script build, cài máy và cập nhật máy Studio, đều chạy bằng tay. Repo chưa có CI và cấu hình giám sát. Kit không phân quyền người dùng nên không có hướng dẫn theo vai trò.

## Tài liệu khác

| Khi cần | Đọc ở đâu |
|---|---|
| Tra hợp đồng Content Studio, thiết kế portable kit hoặc chính sách cleanup | [Đặc tả nghiệp vụ](06-specs/00-README.md) dẫn tới tài liệu thiết kế tương ứng. |
| Tra phần đã nghiệm thu, các mốc M0–M4 và lộ trình tiếp theo | [Theo dõi triển khai](07-implementation/00-README.md) dẫn tới trạng thái, kế hoạch và bằng chứng theo mốc. |
| Đối chiếu đánh giá trước khi tách kit | [Review thiết kế](08-reviews/00-README.md) dẫn tới báo cáo review lịch sử. |

Archive npm chỉ mang theo một số trang cài đặt. Dùng checkout để mở trọn mục lục này.
