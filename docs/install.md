# Cài Voice Content Kit trên máy mới

## Hai artifact

Người phát hành chạy từ checkout Voice Content Kit. Đối số đầu là checkout wrapper 0.1.0 đã đối chiếu ở M0.

```sh
bash scripts/build-release.sh ../ai-cli-wrapper ./dist
```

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
| Giọng Việt CPU | Python 3.12.11, VieNeu 3.2.3, ONNX Runtime 1.24.4, model Turbo và MOSS codec theo revision trong `runtime/media_pins.py`. [VieNeu trên PyPI](https://pypi.org/project/vieneu/3.2.3/) |
| Render Slide | FFmpeg/FFprobe 8.1.1, Chrome Headless Shell 154.0.8037.57 trên macOS arm64. Remotion 4.0.548, compositor theo hệ điều hành và font Be Vietnam Pro 5.2.8 được cài từ npm lockfile. [FFmpeg](https://ffmpeg.org/download.html) · [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/) |
| Caption | `segment` và `disabled` dùng timeline WAV. `word` thêm Whisper.cpp 1.9.1 và model multilingual `ggml-small.bin`. [Whisper.cpp](https://github.com/ggml-org/whisper.cpp/tree/v1.9.1) · [Model ghim theo revision](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin) |

SHA-256 của `ggml-small.bin` là `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`.

## Gateway cùng máy

```sh
tar -xzf ai-cli-wrapper-kit-0.1.0.tar.gz
cd ai-cli-wrapper-kit-0.1.0
./kit.sh setup --workspace /path/to/dedicated/workspace --workspace-id content-generation --provider codex
./kit.sh login codex
./kit.sh doctor
./kit.sh serve
```

Cài CLI Codex trên máy gateway trước bước login hoặc dùng `--install-clis` trong setup. `./kit.sh serve --demo` kiểm tra kết nối ban đầu. Để chạy `generate`, dùng provider và model có thể trả JSON đúng schema của template. Chọn model trên máy gateway qua `providers.codex.model` trong cấu hình wrapper khi cần ghim model. Đưa giá trị từ `./kit.sh caller-key` vào secret store hay biến môi trường của tiến trình gọi CLI.

Từ thư mục dữ liệu khác thư mục cài, chạy `contentkit init --dir ./my-content`. Trong config, đặt `workspaceId: content-generation`, `provider: codex`, `tokenEnv: CONTENT_AI_TOKEN` và dùng `baseUrl: http://127.0.0.1:8893`. Sau đó chạy:

```sh
contentkit doctor --config ./my-content/contentkit.yaml
contentkit generate --config ./my-content/contentkit.yaml \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
```

## Gateway qua TLS

Giữ wrapper ở loopback trên máy gateway. Chạy reverse proxy bên cạnh wrapper, với DNS và chứng thư TLS mà máy video tin cậy. Cấu hình nginx bên dưới thay tiền tố `/gateway/` trước khi chuyển tới wrapper. Giữ dấu gạch cuối trong `proxy_pass` và tắt buffering để CLI nhận SSE từng event. [Tài liệu ngx_http_proxy_module](https://nginx.org/en/docs/http/ngx_http_proxy_module.html)

```nginx
server {
    listen 443 ssl;
    server_name gateway.example.internal;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/key.pem;

    location /gateway/ {
        proxy_pass http://127.0.0.1:8893/;
        proxy_http_version 1.1;
        proxy_buffering off;
        proxy_read_timeout 135s;
    }
}
```

Trên máy video đổi `baseUrl` thành `https://gateway.example.internal/gateway` và đặt `timeoutSeconds: 150` nếu wrapper dùng `[service].timeout_seconds = 120`. Đặt timeout của provider thấp hơn proxy và giới hạn toàn request của CLI. `proxy_read_timeout` đo khoảng im lặng giữa hai lần đọc. Nếu dùng CA nội bộ, cung cấp PEM CA bằng `NODE_EXTRA_CA_CERTS` trước khi khởi động CLI. Giữ bearer key trong cấu hình secret của hai tiến trình, còn file YAML chỉ ghi tên biến. Dữ liệu file đầu vào được đọc trên máy video và gửi dưới dạng nội dung prompt tới workspace trên gateway.

Wrapper dùng `[service].max_parallel` để giới hạn số lần chạy đồng thời. JSON báo hết slot bằng HTTP 429 và timeout provider bằng HTTP 504. SSE báo qua event `error` với code `busy` hoặc `timeout`. CLI chỉ commit plan khi nhận xong response theo giao thức, kể cả khi SSE đã có `run.started`. Sau khi mất phản hồi, kiểm tra manifest và xử lý trạng thái `dispatch_unknown` theo quy trình `resume`.

## Chuẩn bị render offline

Thực hiện trên máy video khi còn mạng. Chọn cache Hugging Face riêng cho kit và giữ cùng `HF_HOME` lúc render. Script tải hai snapshot đã ghim vào cache và chuẩn bị venv; môi trường này tách biệt với Python của gateway.

```sh
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./contentkit-install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Cài FFmpeg/FFprobe và Chrome Headless Shell theo bảng trên. Ví dụ cài Chrome bản tham chiếu trên macOS arm64 vào một thư mục runtime của bạn:

```sh
chrome_version=154.0.8037.57
curl -fL "https://storage.googleapis.com/chrome-for-testing-public/$chrome_version/mac-arm64/chrome-headless-shell-mac-arm64.zip" -o ./chrome.zip
unzip ./chrome.zip -d ./browser
```

Đặt `tools.browserBin` thành đường dẫn tới executable trong thư mục vừa giải nén và `tts.profiles.narration.pythonBin` thành `./.venv-media/bin/python`. Xem [phần cấu hình media](../README.md#xuất-video-slide) để chọn preset, reference và caption. Với render offline, dùng bản plan của run đã sinh hoặc ví dụ nằm trong template. Remotion dùng loopback để phục vụ bundle cho browser, nên môi trường offline cần giữ kết nối loopback.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./contentkit-install/templates/editorial-vertical/examples/plan.json
```

Sau lệnh render, kiểm tra `video.media` trong `run.json` hoặc dùng `ffprobe -v error -show_streams -of json PATH.mp4`. Kết quả fixture Slide gồm track H.264 và AAC, 1080×1920, 30 fps, với audio 48 kHz.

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

Để nghiệm thu sinh nội dung, dùng [gateway cùng máy](#gateway-cùng-máy) hoặc [gateway qua TLS](#gateway-qua-tls). Nếu cài cùng máy, giải nén wrapper, tạo thư mục workspace riêng và cài uv cùng Codex CLI trước khi chạy `kit.sh setup`. Đặt `workspaceId`, `provider`, `baseUrl` và `tokenEnv` trong `my-content/contentkit.yaml` theo cấu hình gateway. Chạy `doctor` rồi `generate` như phần trên và kiểm tra `generation/script.md` cùng `generation/metadata.json` trong thư mục run.

Để nghiệm thu render Slide, cài thêm uv và chạy các lệnh dưới trong Ubuntu. Playwright cung cấp Chromium headless bản Linux ARM64 và cài các thư viện hệ thống cần thiết.

```sh
cd "$HOME/contentkit"
curl -fsSL https://astral.sh/uv/0.8.0/install.sh -o ./uv-install.sh
sh ./uv-install.sh
sudo apt-get update
sudo apt-get install -y --no-install-recommends ffmpeg libsndfile1
export PLAYWRIGHT_BROWSERS_PATH="$PWD/browser"
npx --yes playwright@1.58.2 install --with-deps chromium --only-shell
export HF_HOME="$PWD/my-content/cache/huggingface"
bash ./install/runtime/setup-media.sh "$PWD/my-content/.venv-media"
```

Giữ `HF_HOME` khi chạy CLI. Thêm [cấu hình media](../README.md#xuất-video-slide) vào YAML, với `tools.browserBin` là đường dẫn tuyệt đối tới `browser/chromium_headless_shell-1208/chrome-linux/headless_shell` dưới `$HOME/contentkit`. Đặt `tts.profiles.narration.pythonBin` là `./.venv-media/bin/python`, chọn `voice: {kind: model-default}` và `captions: {mode: segment, language: vi}`.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./install/templates/editorial-vertical/examples/plan.json \
  --output ./my-content/exports/fixture.mp4
ffprobe -v error -show_streams -of json ./my-content/exports/fixture.mp4
```

Ca render dùng plan có sẵn và chạy được khi gateway tắt. Sau khi cả `generate` và `render` đạt, dùng `contentkit run --config ./my-content/contentkit.yaml --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'` để kiểm tra cả hai bước trong cùng một run.

Kết quả trên máy OrbStack mới dùng Ubuntu 24.04.5 ARM64, Node 24.22.1, Python 3.12.11, Chromium headless của Playwright 1.58.2 và FFmpeg 6.1.1. Gateway cài từ tarball wrapper và gọi provider fixture. Cả `generate` và `run` đều qua, `resume` giữ nguyên hash MP4 và số lần gọi provider. Bước render mẫu chạy trong network namespace chỉ có loopback, với cache model và codec đã được tải theo revision ghim rồi sao chép vào máy. FFprobe đo H.264 1080×1920, 30 fps, 383 frame và AAC 48 kHz.
