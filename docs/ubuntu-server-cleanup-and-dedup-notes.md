# Ghi chú vận hành `anhnq-sv`: dọn dẹp file & chống trùng nội dung (làm sau khi test video)

Tài liệu ghi lại yêu cầu vận hành cho server Ubuntu 26.04 (`anhnq-sv`, `192.168.2.86`, SSD 128 GB, 8 GB RAM) để triển khai sau khi xác minh output tạo video thành công.

## 1. Chính sách lưu & dọn dẹp (Cleanup Script)

- **Thư mục tĩnh — tuyệt đối không xóa tự động:**
  - `~/voice-content-kit/install/`
  - `~/voice-content-kit/tools/`
  - `~/voice-content-kit/cache/huggingface/` (model VieNeu TTS)
  - `~/voice-content-kit/gateway/` (wrapper, `wrapper.toml`, state đăng nhập Codex)
  - `~/voice-content-kit/projects/*/contentkit.yaml` & `templates/`
- **Thư mục động — dọn sau khi hoàn tất vòng đời video:**
  - Hiện tại code chỉ dọn `.staging` tạm ([store.mjs](../src/services/media/store.mjs)); mỗi lần render sinh 2 bản MP4 (`data/runs/<runId>/media/render-*/video.mp4` + `exports/<runId>-<hash>.mp4`) và 2 bản WAV (`data/cache/voice/` + `data/runs/<runId>/media/voice-*/`).
  - **Yêu cầu đích:**
    1. Output hiển thị/giữ lại chỉ gồm **file video MP4** chờ kiểm tra / chờ lên lịch đăng.
    2. Sau khi video đã **lên lịch đăng xong** (bước scheduler làm sau, tương tự luồng trên Mac), **xóa luôn cả file video MP4 lẫn toàn bộ nội dung trung gian liên quan** (`data/runs/<runId>/`, file Markdown/contents đầu vào đã xử lý của video đó, và cache WAV cũ không còn cần).
    3. Script dọn dẹp phải kiểm tra file `.lock` trước khi xóa để không đụng run đang chạy, có chế độ `--dry-run`, và chạy định kỳ bằng `systemd timer` / `cron` kèm cảnh báo dung lượng SSD (ngưỡng ví dụ < 20 GB trống).

## 2. Chống trùng nội dung / repo đã render (Dedup Registry)

- Trước khi xóa video và contents liên quan, **chỉ giữ lại log lịch sử nhẹ** (JSONL / SQLite hoặc manifest theo dạng registry đang dùng trên Mac) ghi nhận:
  - Định danh nguồn: URL / `owner/repo` (nếu là repo GitHub) hoặc `sourceKey` / hash nội dung chuẩn hóa + ngôn ngữ + template.
  - Thời điểm render, `runId`, tên file MP4 đã xuất, trạng thái (`rendered`, `scheduled`, `published`, `cleaned`).
- Trước mỗi lần sinh nội dung mới, bước kiểm tra đầu vào tra cứu log lịch sử này để **không sinh lại cùng repo / cùng nội dung đã làm**.
- Khi nối lại scheduler giống trên Mac (lịch đăng tự động), tham chiếu thêm hợp đồng bàn giao ở [m4-legacy-integration.md](m4-legacy-integration.md) và nguồn `../create-video-from-md/my-ai-news-video`.

## 3. Thứ tự ưu tiên hiện tại

1. Cài `voice-content-kit` + `ai-cli-wrapper` lên `anhnq-sv` và **kiểm tra thực tế output video tạo ra** (hình, tiếng, phụ đề, thời gian render).
2. Sau khi duyệt output video -> triển khai **dedup history log** + **script dọn dẹp** + **luồng lên lịch đăng & tự xóa sau khi lên lịch**.
