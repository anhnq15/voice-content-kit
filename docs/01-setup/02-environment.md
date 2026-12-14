---
title: Biến môi trường Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/services/source.mjs
  - src/services/media/settings.mjs
  - src/adapters/process.mjs
  - runtime/setup-media.sh
  - runtime/cache-media.py
  - scripts/setup-contentkit-ubuntu.sh
last_verified: 2026-12-13
---

# Biến môi trường Voice Content Kit

| Biến | Dùng khi nào | Mặc định | Nguồn |
|---|---|---|---|
| `CONTENTKIT_AI_PROFILE` | Chọn profile đã khai báo và ghim lượt gọi vào profile đó. | `ai.active` hoặc `wrapper` | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_AI_BASE_URL` | Ghi đè URL gateway cho profile được chuẩn hóa. | `baseUrl` của profile | [Config](../../src/config/index.mjs) |
| `CONTENT_AI_TOKEN`, `LEGACY_AI_TOKEN` | Tên ví dụ trong YAML. CLI đọc tên được chọn bằng `ai.profiles.*.tokenEnv` trước khi gửi. Cần token khi endpoint đã cấu hình yêu cầu xác thực. | Không có giá trị mặc định | [Config](../../src/config/index.mjs) |
| Tên ở `source.firecrawl.tokenEnv` | Cấp token riêng cho Firecrawl khi bật nguồn URL tùy chọn. | Tắt khi không cấu hình | [Reader](../../src/services/source.mjs) |
| `HF_HOME` | Giữ cache model nhất quán giữa bước chuẩn bị và lúc render. | Do công cụ cache/model quyết định, cấu hình cài Ubuntu đặt riêng cho project | [Script chuẩn bị media](../../runtime/setup-media.sh) |
| `NODE_EXTRA_CA_CERTS` | Đường PEM CA nội bộ cho tiến trình Node khi gọi gateway TLS. | Theo môi trường Node | [Hướng dẫn TLS](03-configure-gateway.md#gateway-qua-tls) |

Khi gateway trả `401`, đối chiếu profile thực tế và tên biến trong `tokenEnv`. Khi render offline không tìm thấy model, đối chiếu `HF_HOME` giữa lần cài cache và lần chạy. [Xử lý lỗi](../05-troubleshooting/00-README.md)
