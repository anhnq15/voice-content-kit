---
title: Đóng gói và chạy Voice Content Kit trên Windows
type: how-to
audience: [dev, ops]
sources:
  - runtime/install.ps1
  - runtime/setup-media.ps1
  - scripts/build-release.sh
  - package.json
last_verified: 2026-12-13
---

# Đóng gói và chạy Voice Content Kit trên Windows

Bản video chạy trong PowerShell trên Windows x64. Máy Windows cần Node.js 24, npm, `uv`, FFmpeg/FFprobe và Chromium headless. Lệnh `run` cần thêm URL của một AI gateway mà máy Windows truy cập được.

## Thư mục

```text
~/voice-content-kit/
  source/                        Checkout dùng để build
  dist/                          voice-content-kit-0.1.0.tgz và SHA-256 của bản build
  install/0.1.0/                 Bản đã giải nén, node_modules và bin/contentkit.cmd
  tools/                         Node, uv, FFmpeg, browser và media-venv nếu cài portable
  cache/huggingface/             Model VieNeu và MOSS dùng chung giữa các project
  projects/video-vi/
    contentkit.yaml              Gateway, công cụ media, giọng và phụ đề
    inputs/                      Markdown và các file nguồn
    templates/my-editorial/      Prompt, plan mẫu, asset và kích thước video
    data/runs/<run-id>/          Manifest, kịch bản, metadata, WAV và checkpoint
    data/cache/                  Cache render và giọng của project
    exports/                     Video MP4 đã hoàn thành
```

## Build và cài

Đặt checkout vào `source`. Đưa thư mục chứa `node.exe`, `npm.cmd` và `uv.exe` vào `PATH` của PowerShell nếu dùng binary portable. FFmpeg và FFprobe có thể dùng qua đường dẫn tuyệt đối trong YAML. Nếu cần Chromium headless, chạy lệnh sau trong PowerShell rồi lấy đường dẫn `chrome-headless-shell.exe` từ thư mục Playwright báo.

```powershell
$playwrightVersion = "1.58.2"
npx.cmd --yes "playwright@$playwrightVersion" install chromium --only-shell
```

```powershell
$root = Join-Path $HOME 'voice-content-kit'
$kit = Join-Path $root 'install\0.1.0'
$project = Join-Path $root 'projects\video-vi'

node "$root\source\scripts\pack-release.mjs" "$root\dist"
Get-FileHash "$root\dist\voice-content-kit-0.1.0.tgz" -Algorithm SHA256
New-Item -ItemType Directory -Path $kit -Force | Out-Null
tar.exe -xzf "$root\dist\voice-content-kit-0.1.0.tgz" --strip-components 1 -C $kit
& "$kit\runtime\install.ps1"
$cli = "$kit\bin\contentkit.cmd"
& $cli init --dir $project

$env:HF_HOME = "$root\cache\huggingface"
& "$kit\runtime\setup-media.ps1" -Venv "$root\tools\media-venv"
```

Nếu PowerShell chặn script cục bộ bằng execution policy, có thể gọi từng script với `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File` trong phạm vi tiến trình đó. Dùng lại `HF_HOME` mỗi khi mở terminal mới. Khi nâng phiên bản, giải nén vào thư mục `install` riêng cho bản mới và giữ thư mục `projects` hiện tại.

## Cấu hình project

Trong `contentkit.yaml`, thay phần `ai` do `init` tạo và thêm phần media theo gateway và công cụ thực tế của bạn. Mẫu dưới đây dùng gateway tương thích Chat Completions. Nếu dùng `ai-cli-wrapper`, thay profile `ai` theo [mẫu YAML của wrapper](03-configure-gateway.md#chọn-gateway).

```yaml
schemaVersion: 1
ai:
  active: gateway
  profiles:
    gateway:
      transport: chat-completions
      baseUrl: https://gateway.example.internal
      model: codex-default
      tokenEnv: CONTENT_AI_TOKEN
      stream: false
      timeoutSeconds: 180
tools:
  ffmpegBin: 'C:\path\to\ffmpeg.exe'
  ffprobeBin: 'C:\path\to\ffprobe.exe'
  browserBin: 'C:\path\to\chrome-headless-shell.exe'
tts:
  defaultProfileByLanguage: {vi: narration}
  profiles:
    narration:
      engine: vieneu
      language: vi
      pythonBin: '..\..\tools\media-venv\Scripts\python.exe'
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      voice: {kind: model-default}
captions: {mode: segment, language: vi}
```

Đặt URL gốc trước `/v1/chat/completions`. Cấp `CONTENT_AI_TOKEN` qua môi trường tiến trình nếu gateway yêu cầu bearer key. Có thể đặt `CONTENTKIT_AI_BASE_URL` để thử endpoint khác trong một phiên PowerShell. Nếu gateway trên Mac hoặc Linux chỉ nghe `127.0.0.1`, cấu hình HTTPS hoặc mở đường hầm tới gateway theo [hướng dẫn kết nối hai máy](03-configure-gateway.md#gateway-qua-tls).

Template mới có kích thước 1080×1920 ở 30 fps. Trên máy 8 GB RAM, có thể thử một job mỗi lần với `width: 720`, `height: 1280`, `fps: 24` trong `templates\my-editorial\template.yaml`.

## Chạy video

```powershell
$root = Join-Path $HOME 'voice-content-kit'
$project = Join-Path $root 'projects\video-vi'
$cli = Join-Path $root 'install\0.1.0\bin\contentkit.cmd'
$env:HF_HOME = Join-Path $root 'cache\huggingface'

& $cli doctor --config "$project\contentkit.yaml"
& $cli run --config "$project\contentkit.yaml" --template my-editorial `
  --topic 'Vì sao nên dùng mật khẩu riêng cho mỗi tài khoản?'
```

Có thể thay `--topic` bằng `--url` hoặc `--file`. Với `--file`, đặt Markdown trong `inputs` của project. Mỗi lần chạy trả về `runId` và đường dẫn MP4. Để tiếp tục một run, dùng `resume --config "$project\contentkit.yaml" --run-id RUN_ID`. Để thử riêng đường xuất video, dùng `render --template my-editorial --plan "$project\templates\my-editorial\examples\plan.json"` với cùng config.
