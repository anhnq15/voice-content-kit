# Voice Content Kit

## 1. Giới thiệu

Voice Content Kit là CLI Node.js tạo kịch bản, metadata và video dọc có giọng đọc tiếng Việt. Kit nhận chủ đề, văn bản, file Markdown hoặc URL công khai, gọi AI qua Gateway để viết nội dung, rồi dựng MP4 trên máy cài kit. Kit dùng độc lập hoặc nhận việc từ Content Studio.

| Loại video | Hình thức | Template để thử |
|---|---|---|
| Slide | Các slide có chữ, sơ đồ và code | `editorial-vertical` |
| HTML Tour | Camera di chuyển trên một trang HTML | `html-tour-generated` |
| Frame | Mỗi cảnh là một trang HTML riêng | `frame-ai` |
| Ads | Quảng cáo sản phẩm từ ảnh có sẵn | `ads-vertical` |

Lệnh sinh nội dung chạy trên macOS, Linux và Windows. Lệnh dựng video chỉ chạy trên macOS và Linux.

```text
src/        # CLI, pipeline, contract và tích hợp
templates/  # Template pack mẫu
runtime/    # Python media, Remotion và installer
docs/       # Cài đặt, tài liệu kỹ thuật và đặc tả
tests/      # Bài kiểm thử, dùng dữ liệu trong fixtures/
scripts/    # Đóng gói, cài máy chủ và nghiệm thu
```

## 2. Cài đặt và chạy lần đầu

Cần Node.js từ 22.19 trong nhánh 22, hoặc từ 24 trở lên. Các lệnh sau chạy từ checkout, chưa cần Gateway hoặc công cụ media.

```sh
npm ci
node src/app/cli.mjs init --dir './Dự án nội dung'
node src/app/cli.mjs templates check --path './Dự án nội dung/templates/my-editorial'
```

Lệnh cuối in JSON có `"id": "my-editorial"` là đạt. [Chạy thử từ mã nguồn](docs/01-setup/01-getting-started.md) giải thích từng bước.

Nếu đã có archive, kiểm checksum và gọi installer đi kèm. [Cài từ archive](docs/01-setup/05-install-release.md) · [Ubuntu](docs/01-setup/06-ubuntu-server.md) · [Windows](docs/01-setup/07-windows.md)

## 3. Cách dùng

### Sinh nội dung

Các ví dụ dưới đây dùng lệnh `contentkit` của bản cài từ archive. Khi chạy từ checkout, thay `contentkit` bằng `node src/app/cli.mjs`.

Trong `contentkit.yaml`, đổi `workspaceId` và `provider` sang workspace và provider có quyền trên wrapper, rồi đặt `tokenEnv: CONTENT_AI_TOKEN` và cung cấp token qua biến môi trường. Profile demo dùng để kiểm tra kết nối wrapper. Chọn provider trả JSON theo schema của template để chạy `generate`.

```sh
contentkit doctor --config './Dự án nội dung/contentkit.yaml'
contentkit generate --config './Dự án nội dung/contentkit.yaml' \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
contentkit status --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
contentkit resume --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
```

Dùng đúng một nguồn trong `--topic`, `--text`, `--file`, `--url`. Đường dẫn trong config lấy thư mục chứa config làm gốc. `--file` và `--template-path` lấy thư mục gọi CLI làm gốc. File nguồn phải thuộc một trong các `paths.inputDirs`. Khi template có nhiều phiên bản, chọn `--template ID@VERSION`.

Để sinh nội dung có nhân vật Chibi, chọn [Slide 3 bước](docs/01-setup/04-prepare-media.md#slide-có-chibi), [HTML Tour từ snapshot](docs/01-setup/04-prepare-media.md#html-tour-có-chibi) hoặc [Frame 3 nhịp](docs/01-setup/04-prepare-media.md#frame-có-chibi).

`paths.runsDir` mặc định là `data/runs` bên cạnh config. Mỗi run có `run.json`, `source.json`, snapshot template và thư mục `generation` chứa `plan.json`, `script.md`, `metadata.json` khi hoàn tất. Manifest ghi số ký tự/byte đã gửi và số ký tự nguồn được lược để giữ ngân sách prompt. Khi trạng thái là `dispatch_unknown`, chỉ dùng `resume --resend-unknown` sau khi quyết định gửi một lần mới.

### Dựng video

`contentkit run` sinh nội dung rồi render. `contentkit render --run-id RUN_ID` dùng plan của run cũ. Các cấu hình YAML và ví dụ theo từng loại giọng nằm trong [hướng dẫn chuẩn bị media](docs/01-setup/04-prepare-media.md#xuất-video-slide). [Cấu hình gateway](docs/01-setup/03-configure-gateway.md#chọn-gateway) mô tả profile wrapper và transport tương thích.

### Lệnh khác

| Việc | Lệnh |
|---|---|
| Lưu nguồn từ RSS, GitHub Trending hoặc tin tức | `contentkit collect`, xem [Thu thập nguồn](docs/04-operations/02-collect-sources.md) |
| Gom tín hiệu xu hướng cho từng mảng nội dung | `contentkit trends collect`, xem [Gom tín hiệu xu hướng](docs/02-architecture/03-data-flow.md#gom-tín-hiệu-xu-hướng) |
| Lập báo cáo xu hướng từ gói tín hiệu bằng agent nghiên cứu | `contentkit trends analyze`, `show`, `list`, `install-skill`, xem [Làm mới báo cáo xu hướng](docs/04-operations/04-trend-reports.md) |
| Xếp bài theo xu hướng, đưa từ khoá vào kịch bản | `contentkit collect --sort-order trend_score`, `contentkit run --trend-topic`, xem [Xếp theo xu hướng](docs/04-operations/02-collect-sources.md#xếp-theo-xu-hướng) |
| Tra run cũ và chống trùng | `contentkit history` |
| Giải phóng ổ đĩa | `contentkit cleanup`, `contentkit cleanup-orphans`, xem [Dọn dữ liệu và sao lưu](docs/04-operations/03-cleanup-backup.md) |

[Danh sách 29 lệnh](docs/02-architecture/02-features.md) ghi việc của từng lệnh.

### Kiểm thử

`npm test` kiểm tra contract, timing, phục hồi, tranh chấp giữa các tiến trình, và so các trang tra cứu với code. `npm run test:pack` dùng installer của tarball với npm cache mới. Bài kiểm thử chạy CLI ngoài repo, dùng package chỉ đọc và xác nhận chỉ gọi provider fixture một lần.

## 4. Cập nhật

Với bản cài từ archive, dùng thư mục cài mới cho phiên bản mới rồi xác nhận `doctor` và fixture với cấu hình project đang dùng. Giữ config và dữ liệu ngoài thư mục package. [Cài hai artifact](docs/01-setup/05-install-release.md#hai-artifact)

## 5. Tài liệu chi tiết

Đọc [mục lục tài liệu](docs/README.md) để tra CLI, cấu hình, kiến trúc, vận hành, lịch sử nghiệm thu và đặc tả. Mục lục đầy đủ nằm trong checkout; gói npm chỉ kèm các trang cài đặt được liệt kê trong `package.json`.

## 6. Khi gặp lỗi và hỗ trợ

Kiểm `doctor` và `status` theo run ID, rồi đối chiếu [mã và thông báo lỗi](docs/05-troubleshooting/01-error-codes.md). Khi chuyển lỗi cho người khác, gửi phiên bản Node, commit hoặc phiên bản gói, câu lệnh, run ID và stderr đã lọc token, đường dẫn riêng và nội dung nguồn nhạy cảm.
