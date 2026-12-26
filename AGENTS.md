# Hướng dẫn agent cho voice-content-kit

Đây là repo triển khai kit sinh nội dung và video. Source hiện có để đối chiếu nằm ở hai project đồng cấp.

| Phần | Đường dẫn từ root repo này |
|---|---|
| Voice UI gốc, dùng để đối chiếu hình và hành vi | `../create-video-from-md/my-ai-news-video` |
| Content Studio, nơi gọi kit và giữ kế hoạch chung | `../content-studio-ui` |
| AI gateway | `../../10-ai-kit/ai-cli-wrapper` |

Đọc theo thứ tự sau trước khi triển khai.

1. [Trạng thái triển khai](docs/07-implementation/02-status.md) và [task còn mở](docs/07-implementation/05-tasks/00-README.md)
2. [Đặc tả Voice Kit V1](docs/06-specs/01-voice-kit-v1.md) và [chính sách cleanup](docs/06-specs/02-cleanup-policy.md)
3. [Tổng quan kiến trúc](docs/02-architecture/01-overview.md)

Các mốc M0 đến M4 đã nghiệm thu. [Thiết kế portable kit](docs/06-specs/03-portable-kit-design.md), [kế hoạch ban đầu](docs/07-implementation/06-archive/10-portable-kit-plan.md) và [review độc lập](docs/08-reviews/01-2026-12-03-portable-kit-design.md) là hồ sơ để tra lý do thiết kế. Triển khai theo task người dùng giao và kiểm chứng từng module trước khi nối với module kế tiếp.

Thực hiện các thay đổi triển khai trong repo này. Dùng các project trong bảng để đọc và đối chiếu. Các thay đổi ở project nguồn, gateway hoặc lịch Orca 17:30 cần có nhiệm vụ riêng hoặc chỉ dẫn rõ trong lượt làm việc. Kiểm thử scheduler bằng store và publisher fixture.

Nếu checkout nguồn đặt ở chỗ khác, tìm đường dẫn thực trên máy trước khi chạy lệnh. File cấu hình runtime cung cấp URL gateway, path dữ liệu và các công cụ media. Không ghi token hoặc đường dẫn máy cá nhân vào cấu hình mặc định.

## Kỷ luật cập nhật Plan, Docs và Xác minh

- **Làm xong mục nào, cập nhật plan & docs ngay trước khi báo xong (không đợi nhắc):** sau mỗi task, đợt tính năng hoặc hạng mục vận hành/hạ tầng, phải cập nhật đồng bộ bảng tiến độ trong plan liên quan (`docs/08-reviews/*`, `docs/07-implementation/05-tasks/*`, và kế hoạch chung ở [`../content-studio-ui/docs/07-implementation/03-task-plan.md`](../content-studio-ui/docs/07-implementation/03-task-plan.md) khi task có phạm vi sửa repo đó), trạng thái triển khai ([`docs/07-implementation/02-status.md`](docs/07-implementation/02-status.md)) và tài liệu đặc tả/cài đặt bị ảnh hưởng (`docs/06-specs/*`, `docs/01-setup/*`, `docs/04-operations/*`), kèm ghi rõ cả các mục tùy chọn chưa làm.
- **Xác minh trực tiếp trước khi đề xuất hoặc kết luận:** luôn kiểm tra đường dẫn file, biến môi trường, gói cài đặt và trạng thái service thực tế (kể cả trên `anhnq-sv`) thay vì suy đoán; chạy test/smoke tương ứng trước khi commit & push `main`.
- **Trang tra cứu có test:** khi thêm lệnh CLI, mã lỗi, biến môi trường hoặc khoá config, sửa trang tra cứu tương ứng. `tests/docs-reference.test.mjs` so các danh sách này với code.
- **Không rò rỉ bí mật:** tuyệt đối không in, ghi log, lưu DB hoặc commit token, API key, OAuth secret hay proxy secret.
