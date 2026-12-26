---
title: Biến môi trường Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/services/source.mjs
  - src/services/media/settings.mjs
  - src/adapters/process.mjs
  - src/services/host-lock.mjs
  - runtime/setup-media.sh
  - runtime/cache-media.py
  - scripts/setup-contentkit-ubuntu.sh
last_verified: 2026-12-26
---

# Biến môi trường Voice Content Kit

## Gateway, token và cache

| Biến | Dùng khi nào | Mặc định | Nguồn |
|---|---|---|---|
| `CONTENTKIT_AI_PROFILE` | Chọn profile đã khai báo và ghim lượt gọi vào profile đó. | `ai.active` hoặc `wrapper` | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_AI_BASE_URL` | Thay URL gateway của mọi profile trong `ai.profiles`. | `baseUrl` của profile | [Config](../../src/config/index.mjs) |
| `CONTENT_AI_TOKEN`, `LEGACY_AI_TOKEN` | Tên ví dụ trong YAML. CLI đọc tên được chọn bằng `ai.profiles.*.tokenEnv` trước khi gửi. Cần token khi endpoint đã cấu hình yêu cầu xác thực. | Không có giá trị mặc định | [Config](../../src/config/index.mjs) |
| Tên ở `source.firecrawl.tokenEnv` | Cấp token riêng cho Firecrawl khi bật nguồn URL tùy chọn. | Tắt khi không cấu hình | [Reader](../../src/services/source.mjs) |
| `CONTENTKIT_YOUTUBE_API_KEY` | API key của YouTube Data API v3 cho adapter `youtube-search` của `trends collect`. Tạo key trong Google Cloud Console sau khi bật YouTube Data API v3. Mỗi từ khoá gốc tốn khoảng 101 đơn vị quota. | Không đặt, adapter báo `source_not_configured` | [Gom tín hiệu](../../src/pipeline/trends-collect.mjs) |
| `HF_HOME` | Đường dẫn tuyệt đối tới cache model. Dùng cùng giá trị khi chuẩn bị media và khi render. | Do công cụ cache/model quyết định, cấu hình cài Ubuntu đặt riêng cho project | [Script chuẩn bị media](../../runtime/setup-media.sh) |
| `HF_HUB_CACHE` | Không dùng với kit. Script chuẩn bị media dừng nếu biến này đang được đặt, nên chạy `unset HF_HUB_CACHE` trước. | Không đặt | [Script chuẩn bị media](../../runtime/setup-media.sh) |
| `NODE_EXTRA_CA_CERTS` | Đường PEM CA nội bộ cho tiến trình Node khi gọi gateway TLS. | Theo môi trường Node | [Hướng dẫn TLS](03-configure-gateway.md#gateway-qua-tls) |

## Thư mục trạng thái

4 biến dưới đây thay giá trị tương ứng trong nhóm `paths` của `contentkit.yaml`. Đường dẫn tương đối tính từ thư mục gọi CLI. "Thư mục dữ liệu" là thư mục cha của `paths.runsDir`, mặc định là `data`.

| Biến | Dùng khi nào | Mặc định | Nguồn |
|---|---|---|---|
| `CONTENTKIT_HISTORY_DB` | Đặt file SQLite giữ lịch sử và chống trùng. | `state/history.db` trong thư mục dữ liệu | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_RECEIPTS_DIR` | Đặt thư mục receipt bàn giao mà `cleanup` được đọc. | `receipts` trong thư mục dữ liệu | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_PINS_DIR` | Đặt thư mục khoá giữ artifact đang được xem hoặc bàn giao. | `pins` trong thư mục dữ liệu | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_CLEANUP_DIR` | Đặt thư mục nhật ký dọn dữ liệu. | `state/cleanup` trong thư mục dữ liệu | [Config](../../src/config/index.mjs) |

## Khoá máy dựng

Kit dùng một khoá chung để mỗi máy chỉ dựng 1 video tại một thời điểm. Khoá cần Python 3 và chỉ chạy trên Linux và macOS.

| Biến | Dùng khi nào | Mặc định | Nguồn |
|---|---|---|---|
| `PYTHON3_BIN` | Chỉ tới Python 3 khi `python3` không có trong `PATH`. | `python3` | [Khoá máy dựng](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_FILE` | Đổi file khoá. Studio và kit trên cùng máy phải dùng chung giá trị. | `~/content-studio-data/locks/heavy-work.lock` | [Khoá máy dựng](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_STATE_DIR` | Đổi thư mục ghi trạng thái và nhật ký khoá. | `~/content-studio-data/locks/state` | [Khoá máy dựng](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_TOKEN` | Studio tự đặt để giao khoá đang giữ cho kit. Không đặt bằng tay và không ghi ra log. | Không đặt | [Khoá máy dựng](../../src/services/host-lock.mjs) |

## Khi gặp lỗi

Khi gateway trả `401`, đối chiếu profile thực tế và tên biến trong `tokenEnv`. Khi render offline không tìm thấy model, đối chiếu `HF_HOME` giữa lần cài cache và lần chạy. [Xử lý lỗi](../05-troubleshooting/00-README.md)
