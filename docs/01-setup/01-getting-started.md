---
title: Chạy thử Voice Content Kit từ mã nguồn
type: tutorial
audience: [dev]
sources:
  - package.json
  - package-lock.json
  - src/app/cli.mjs
  - templates/editorial-vertical/template.yaml
last_verified: 2026-12-13
---

# Chạy thử Voice Content Kit từ mã nguồn

Cần Git, npm và Node.js 22 từ 22.19.0 trở lên hoặc Node.js 24 trở lên theo `engines` trong [manifest](../../package.json). Ca này tạo một project mẫu dưới thư mục tạm và kiểm tra template. Chỉ bước cài dependency cần npm registry khi cache chưa có gói.

1. Vào root checkout `voice-content-kit` và cài theo lockfile.

   ```sh
   npm ci
   ```

2. Khởi tạo project và kiểm tra template vừa tạo.

   ```sh
   voice_demo_dir="$(mktemp -d)"
   node src/app/cli.mjs init --dir "$voice_demo_dir/project"
   node src/app/cli.mjs templates check --path "$voice_demo_dir/project/templates/my-editorial"
   ```

3. `init` in đường dẫn `contentkit.yaml` và starter pack. `templates check` in JSON có `"id": "my-editorial"` và danh sách asset. Kiểm tra [cây xử lý lỗi](../05-troubleshooting/00-README.md) nếu lệnh trả lỗi.

Bước này kiểm CLI và template. Để tạo clip có giọng đọc, chuẩn bị gateway cho `generate` hoặc cài media và dùng plan có sẵn cho `render`. [Cài từ gói và chuẩn bị media](05-install-release.md)
