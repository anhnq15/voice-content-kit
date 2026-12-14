# Hướng dẫn agent cho voice-content-kit

Đây là repo triển khai kit sinh nội dung và video. Source hiện có để đối chiếu nằm ở hai project đồng cấp.

| Phần | Đường dẫn từ root repo này |
|---|---|
| Voice UI, pipeline hiện tại, VieNeu và Remotion | `../create-video-from-md/my-ai-news-video` |
| AI gateway | `../ai-cli-wrapper` |

Đọc theo thứ tự sau trước khi triển khai.

1. [Thiết kế và skeleton](docs/06-specs/03-portable-kit-design.md)
2. [Kế hoạch và tiêu chí nghiệm thu](docs/07-implementation/06-archive/10-portable-kit-plan.md)
3. [Review độc lập](docs/08-reviews/01-2026-12-03-portable-kit-design.md)

Mốc đầu tiên là M0. Đối chiếu source của hai project, ghi lại phiên bản làm baseline và chuẩn bị fixture. Sau đó triển khai theo mốc người dùng giao. Đưa từng module vào repo mới và kiểm chứng module đó trước khi nối với các module kế tiếp.

Thực hiện các thay đổi triển khai trong repo này. Dùng hai project nguồn để đọc và đối chiếu. Các thay đổi ở project nguồn, gateway hoặc lịch Orca 17:30 cần có nhiệm vụ riêng hoặc chỉ dẫn rõ trong lượt làm việc. Kiểm thử scheduler bằng store và publisher fixture.

Nếu checkout nguồn đặt ở chỗ khác, tìm đường dẫn thực trên máy trước khi chạy lệnh. File cấu hình runtime cung cấp URL gateway, path dữ liệu và các công cụ media. Không ghi token hoặc đường dẫn máy cá nhân vào cấu hình mặc định.
