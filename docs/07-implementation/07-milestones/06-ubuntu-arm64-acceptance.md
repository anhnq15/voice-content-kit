---
title: Nghiệm thu Ubuntu ARM64 trong OrbStack
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# Nghiệm thu Ubuntu ARM64 trong OrbStack

Ca nghiệm thu này thuộc mốc phát hành portable kit, dùng máy Linux ARM64 trong OrbStack. Đây là bằng chứng lịch sử của mốc và ghi rõ bản đã thử.

## Nghiệm thu trên Ubuntu 24.04 ARM64 trong OrbStack

Trên Mac Apple Silicon, dùng máy ARM64 mặc định. Đóng gói vào thư mục riêng để phân biệt bản từ checkout hiện tại với các bản 0.1.0 đã build trước.

```sh
# Tại root repo trên Mac
bash scripts/build-release.sh ../ai-cli-wrapper ./dist/acceptance-m4
orb create ubuntu:noble contentkit-acceptance
orb -m contentkit-acceptance
```

Trong Ubuntu, cài Node.js 24.22.1 bản `linux-arm64`.

```sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl
mkdir -p "$HOME/contentkit/node"
cd "$HOME/contentkit/node"
node_dist=node-v24.22.1-linux-arm64
curl -fsSLO "https://nodejs.org/dist/v24.22.1/$node_dist.tar.gz"
curl -fsSLO https://nodejs.org/dist/v24.22.1/SHASUMS256.txt
sha256sum --ignore-missing -c SHASUMS256.txt
tar -xzf "$node_dist.tar.gz" --strip-components=1
export PATH="$PWD/bin:$HOME/.local/bin:$PATH"
```

Sao chép hai archive và `SHA256SUMS` vào ổ của máy Linux. OrbStack cho đọc file trên Mac dưới `/mnt/mac`, ví dụ `/mnt/mac/Users/<mac-user>/.../dist/acceptance-m4`. Sau khi chuyển file, chạy các lệnh sau trong thư mục chứa archive.

```sh
uname -m
node --version
sha256sum -c SHA256SUMS
mkdir -p "$HOME/contentkit/install"
tar -xzf voice-content-kit-0.1.0.tgz --strip-components=1 -C "$HOME/contentkit/install"
bash "$HOME/contentkit/install/runtime/install.sh"
export PATH="$HOME/contentkit/install/bin:$HOME/.local/bin:$PATH"
contentkit init --dir "$HOME/contentkit/my-content"
```

Để nghiệm thu sinh nội dung, dùng [gateway cùng máy](../../01-setup/03-configure-gateway.md#gateway-cùng-máy) hoặc [gateway qua TLS](../../01-setup/03-configure-gateway.md#gateway-qua-tls). Nếu cài cùng máy, giải nén wrapper, tạo thư mục workspace riêng và cài uv cùng Codex CLI trước khi chạy `kit.sh setup`. Đặt `workspaceId`, `provider`, `baseUrl` và `tokenEnv` trong `my-content/contentkit.yaml` theo cấu hình gateway. Chạy `doctor` rồi `generate` như phần trên và kiểm tra `generation/script.md` cùng `generation/metadata.json` trong thư mục run.

Để nghiệm thu render Slide, cài thêm uv và chạy các lệnh dưới trong Ubuntu. Playwright cung cấp Chromium headless bản Linux ARM64 và cài các thư viện hệ thống cần thiết.

```sh
cd "$HOME/contentkit"
curl -fsSL https://astral.sh/uv/0.8.0/install.sh -o ./uv-install.sh
sh ./uv-install.sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends ffmpeg libsndfile1
export PLAYWRIGHT_BROWSERS_PATH="$PWD/browser"
playwright_version=1.58.2
npx --yes "playwright@$playwright_version" install --with-deps chromium --only-shell
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Giữ `HF_HOME` khi chạy CLI. Thêm [cấu hình media](../../01-setup/04-prepare-media.md#xuất-video-slide) vào YAML, với `tools.browserBin` là đường dẫn tuyệt đối tới `browser/chromium_headless_shell-1208/chrome-linux/headless_shell` dưới `$HOME/contentkit`. Đặt `tts.profiles.narration.pythonBin` là `./.venv-media/bin/python`, chọn `voice: {kind: model-default}` và `captions: {mode: segment, language: vi}`.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./install/templates/editorial-vertical/examples/plan.json \
  --output ./my-content/exports/fixture.mp4
ffprobe -v error -show_streams -of json ./my-content/exports/fixture.mp4
```

Ca render dùng plan có sẵn và chạy được khi gateway tắt. Sau khi cả `generate` và `render` đạt, dùng `contentkit run --config ./my-content/contentkit.yaml --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'` để kiểm tra cả hai bước trong cùng một run.

Kết quả trên máy OrbStack mới dùng Ubuntu 24.04.5 ARM64, Node 24.22.1, Python 3.12.11, Chromium headless của Playwright 1.58.2 và FFmpeg 6.1.1. Gateway cài từ tarball wrapper và gọi provider fixture. Cả `generate` và `run` đều qua, `resume` giữ nguyên hash MP4 và số lần gọi provider. Bước render mẫu chạy trong network namespace chỉ có loopback, với cache model và codec đã được tải theo revision ghim rồi sao chép vào máy. FFprobe đo H.264 1080×1920, 30 fps, 383 frame và AAC 48 kHz.
