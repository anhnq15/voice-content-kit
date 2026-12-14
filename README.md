# Voice Content Kit

## 1. Giới thiệu

CLI Node.js tạo kịch bản, metadata và video có giọng đọc tiếng Việt. Slide nhận chủ đề, văn bản, Markdown hoặc URL công khai. HTML Tour kể theo snapshot HTML tĩnh trong pack. Kit hỗ trợ hai giao thức gateway, template riêng và phục hồi từ snapshot của từng run.

```text
src/        # CLI, pipeline, contract và tích hợp
templates/  # Template pack mẫu
runtime/    # Python media, Remotion và installer
docs/       # Cài đặt, tài liệu kỹ thuật và đặc tả
```

## 2. Cài đặt và chạy lần đầu

Với checkout, dùng Node.js theo `engines` trong [package.json](package.json), chạy `npm ci`, rồi kiểm `init` và `templates check`. Ca này kiểm CLI và template mà chưa cần gateway hoặc media. [Chạy thử từ mã nguồn](docs/01-setup/01-getting-started.md)

Nếu đã có archive, kiểm checksum và gọi installer đi kèm. [Cài từ archive](docs/01-setup/05-install-release.md) · [Ubuntu](docs/01-setup/06-ubuntu-server.md) · [Windows](docs/01-setup/07-windows.md)

## 3. Cách dùng

### Sinh nội dung

```sh
contentkit init --dir './Dự án nội dung'
contentkit templates check --path './Dự án nội dung/templates/my-editorial'
```

Trong `contentkit.yaml`, đổi `workspaceId` và `provider` sang workspace và provider có quyền trên wrapper, rồi đặt `tokenEnv: CONTENT_AI_TOKEN` và cung cấp token qua biến môi trường. Profile demo dùng để kiểm tra kết nối wrapper. Chọn provider trả JSON theo schema của template để chạy `generate`.

```sh
contentkit doctor --config './Dự án nội dung/contentkit.yaml'
contentkit generate --config './Dự án nội dung/contentkit.yaml' \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
contentkit status --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
contentkit resume --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
```

Dùng đúng một nguồn trong `--topic`, `--text`, `--file`, `--url`. Đường dẫn trong config lấy thư mục chứa config làm gốc. `--file` và `--template-path` lấy thư mục gọi CLI làm gốc. File nguồn phải thuộc một trong các `paths.inputDirs`. Khi template có nhiều phiên bản, chọn `--template ID@VERSION`.

Để sinh nội dung có chibi, chọn [Slide ba bước](docs/01-setup/04-prepare-media.md#slide-có-chibi) hoặc [HTML Tour từ snapshot](docs/01-setup/04-prepare-media.md#html-tour-có-chibi). Phần Frame có [kế hoạch riêng sau V11](docs/07-implementation/05-tasks/04-V13.md).

`paths.runsDir` mặc định là `data/runs` bên cạnh config. Mỗi run có `run.json`, `source.json`, snapshot template và thư mục `generation` chứa `plan.json`, `script.md`, `metadata.json` khi hoàn tất. Manifest ghi số ký tự/byte đã gửi và số ký tự nguồn được lược để giữ ngân sách prompt. Khi trạng thái là `dispatch_unknown`, chỉ dùng `resume --resend-unknown` sau khi quyết định gửi một lần mới.

### Render Slide

`contentkit run` sinh nội dung rồi render. `contentkit render --run-id RUN_ID` dùng plan của run cũ. Các cấu hình YAML và ví dụ theo từng loại giọng nằm trong [hướng dẫn chuẩn bị media](docs/01-setup/04-prepare-media.md#xuất-video-slide). [Cấu hình gateway](docs/01-setup/03-configure-gateway.md#chọn-gateway) mô tả profile wrapper và transport tương thích.

### Kiểm thử

`npm test` kiểm tra contract, timing, phục hồi và tranh chấp giữa các tiến trình. `npm run test:pack` dùng installer của tarball với npm cache mới. Bài kiểm thử chạy CLI ngoài repo, dùng package chỉ đọc và xác nhận chỉ gọi provider fixture một lần.

## 4. Cập nhật

Với bản cài từ archive, dùng thư mục cài mới cho phiên bản mới rồi xác nhận `doctor` và fixture với cấu hình project đang dùng. Giữ config và dữ liệu ngoài thư mục package. [Cài hai artifact](docs/01-setup/05-install-release.md#hai-artifact)

## 5. Tài liệu chi tiết

Đọc [mục lục tài liệu](docs/README.md) để tra CLI, kiến trúc, giới hạn, lịch sử nghiệm thu và đặc tả Content Studio. Mục lục đầy đủ nằm trong checkout; gói npm chỉ kèm các trang cài đặt được liệt kê trong `package.json`.

## 6. Khi gặp lỗi và hỗ trợ

Kiểm `doctor` và `status` theo run ID, rồi đối chiếu [mã và thông báo lỗi](docs/05-troubleshooting/01-error-codes.md). Khi chuyển lỗi cho người khác, gửi phiên bản Node, commit hoặc phiên bản gói, câu lệnh, run ID và stderr đã lọc token, đường dẫn riêng và nội dung nguồn nhạy cảm.
