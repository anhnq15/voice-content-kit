---
title: Cài Voice Content Kit từ gói phát hành
type: how-to
audience: [dev, ops]
sources:
  - package.json
  - scripts/build-release.sh
  - scripts/pack-release.mjs
  - runtime/install.sh
last_verified: 2026-12-26
---

# Cài Voice Content Kit từ gói phát hành

## Hai artifact

Người phát hành chạy từ checkout Voice Content Kit. Script chỉ nhận wrapper có `uv.lock` đã nghiệm thu, tức commit `14696b4` của repo `ai-cli-wrapper`. Xuất commit này ra thư mục riêng rồi build. Thay `/path/to/ai-cli-wrapper` bằng checkout wrapper trên máy.

```sh
wrapper_src="$(mktemp -d)"
git -C /path/to/ai-cli-wrapper archive 14696b4 | tar -x -C "$wrapper_src"
bash scripts/build-release.sh "$wrapper_src" ./dist
```

`./dist` có 2 archive và `SHA256SUMS`. Nếu script báo `The wrapper lockfile differs from the validated 0.1.0 baseline.`, checkout wrapper đang ở commit khác. Không đổi hash trong `scripts/build-release.sh` khi chưa nghiệm thu bản wrapper mới.

Commit `14696b4` chưa có chức năng tra lượt gửi theo `attemptId` và chọn tài khoản trong một provider. Máy cần 2 chức năng này phải chạy Gateway từ bản wrapper mới hơn. Bản phát hành Studio đóng gói Gateway theo cấu hình riêng, không qua script này.

Chuyển hai archive và file `SHA256SUMS` đi kèm tới các máy cần cài. Xác minh checksum từ bản kê do người phát hành cung cấp. Mỗi máy chỉ cần archive của thành phần nó chạy.

```sh
shasum -a 256 -c SHA256SUMS
mkdir -p ./contentkit-install
tar -xzf voice-content-kit-0.1.0.tgz --strip-components=1 -C ./contentkit-install
bash ./contentkit-install/runtime/install.sh
export PATH="$PWD/contentkit-install/bin:$PATH"
```

Installer dùng npm và registry trong lúc cài. Nó khôi phục lockfile nằm trong archive và chạy `npm ci` để ghim cả dependency bắc cầu, gồm `ws` 8.23.1 mà Remotion nạp. Dùng một thư mục cài riêng cho mỗi phiên bản. Sau khi cài, CLI có thể chạy với thư mục package chỉ đọc. Đặt config, inputs, cache và output trong thư mục dữ liệu riêng.

| Capability | Thành phần và bản tham chiếu |
|---|---|
| `generate` | Node.js 22.23.4 trên macOS arm64, Node 24.22.1 trên máy khách Linux arm64. Schema và template nằm trong archive. [Node.js](https://nodejs.org/en/download) |
| Gateway | Wrapper 0.1.0 với `uv.lock` đi kèm. Python 3.13.5 và uv 0.8.0 là bản tham chiếu macOS. CLI và xác thực provider nằm trên máy gateway. [uv](https://docs.astral.sh/uv/) |

## Sau khi cài

Chạy `contentkit init --dir ./my-content` để tạo cấu hình mẫu. Chọn [gateway](03-configure-gateway.md) nếu cần sinh nội dung hoặc [chuẩn bị media](04-prepare-media.md) nếu đã có plan để render.

Hướng dẫn riêng theo máy nằm ở [Ubuntu Server](06-ubuntu-server.md) và [Windows](07-windows.md).
