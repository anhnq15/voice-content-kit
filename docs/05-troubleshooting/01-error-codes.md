---
title: Tra lỗi Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/doctor.mjs
  - src/config/index.mjs
  - src/services/source.mjs
  - src/services/media/settings.mjs
  - src/pipeline/generate.mjs
  - src/adapters/ai.mjs
last_verified: 2026-12-13
---

# Tra lỗi Voice Content Kit

CLI in thông báo ra stderr. Nếu có run ID, ưu tiên đọc manifest bằng `contentkit status` để phân biệt lỗi của bước đang chạy.

| Thông báo hoặc trạng thái | Nguyên nhân | Cách xử lý | Nguồn |
|---|---|---|---|
| `Provide exactly one of --text, --topic, --file or --url` | Thiếu nguồn hoặc truyền nhiều nguồn. | Chọn 1 cờ nguồn và chạy lại. | [CLI](../../src/app/cli.mjs) |
| `Source file is outside configured inputDirs` | File thật nằm ngoài root được phép. | Đưa file vào thư mục input của project hoặc sửa đường dẫn cấu hình được cấp. | [SourceService](../../src/services/source.mjs) |
| `Page has insufficient readable article content` | Reader không thu được nội dung bài đủ dùng. | Chọn URL bài công khai hỗ trợ đọc hoặc nhập bản Markdown đã chuẩn bị. | [SourceService](../../src/services/source.mjs) |
| `Missing or invalid environment variable <tên>` | Config chọn token không được nạp hoặc chứa ký tự ngoài định dạng. | Kiểm `tokenEnv` và cấp secret cho process gọi CLI. | [Config](../../src/config/index.mjs) |
| `dispatch_unknown` | Chưa xác minh được kết quả Gateway của attempt. | Đọc attempt qua `status` và đối chiếu log Gateway. `resume --resend-unknown` gửi một lượt mới theo quyết định của người vận hành. | [Pipeline generate](../../src/pipeline/generate.mjs) |
| `Configure tools.browserBin or install Chromium on PATH` | Không tìm thấy executable browser. | Chọn browser đã cài rồi chạy `doctor`. | [Media settings](../../src/services/media/settings.mjs) |
| `captions.modelPath is required for word captions` | Chế độ từng từ thiếu model Whisper. | Cấu hình model hoặc chọn `segment` nếu chỉ cần timing theo đoạn. | [Media settings](../../src/services/media/settings.mjs) |
