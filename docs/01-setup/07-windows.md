---
title: Đóng gói và sinh nội dung trên Windows
type: how-to
audience: [dev, ops]
sources:
  - runtime/install.ps1
  - scripts/build-release.sh
  - package.json
  - src/services/host-lock.mjs
last_verified: 2026-12-26
---

# Đóng gói và sinh nội dung trên Windows

Trên Windows, kit chỉ dùng để đóng gói và sinh nội dung bằng `generate`. Các lệnh `run`, `render` và `prepare-voice` không dựng được video, vì khoá máy dựng chỉ hỗ trợ Linux và macOS. Chúng dừng với lỗi `lock_recovery_blocked` và thông báo `Unable to determine host bootId on platform win32`. Khi máy đã cấu hình giọng và công cụ media, `run` chỉ dừng sau khi đã gọi AI, nên không dùng lệnh này trên Windows.

Máy cần Node.js 24, npm và URL của một AI gateway mà máy truy cập được. Để có MP4, chuyển plan sang [máy Ubuntu](06-ubuntu-server.md) hoặc máy Mac ở bước cuối.

## Thư mục

```text
~/voice-content-kit/
  source/                        Checkout dùng để build
  dist/                          voice-content-kit-0.1.0.tgz
  install/0.1.0/                 Bản đã giải nén, node_modules và bin/contentkit.cmd
  projects/video-vi/
    contentkit.yaml              Cấu hình gateway
    inputs/                      Markdown và các file nguồn
    templates/my-editorial/      Prompt, plan mẫu và asset
    data/runs/<run-id>/          Manifest, plan, kịch bản và metadata
```

## Build và cài

Đặt checkout vào `source`. Nếu dùng Node bản portable, thêm thư mục chứa `node.exe` và `npm.cmd` vào `PATH` của PowerShell.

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
```

Nếu PowerShell chặn script cục bộ, gọi script bằng `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File`. Khi nâng phiên bản, giải nén vào thư mục `install` mới và giữ thư mục `projects` hiện tại.

## Cấu hình gateway

Trong `contentkit.yaml`, thay phần `ai` do `init` tạo. Mẫu dưới đây dùng gateway tương thích Chat Completions. Nếu dùng `ai-cli-wrapper`, thay bằng [mẫu YAML của wrapper](03-configure-gateway.md#chọn-gateway).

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
```

Đặt URL gốc, không kèm `/v1/chat/completions`. Cấp `CONTENT_AI_TOKEN` qua môi trường của tiến trình. Nếu gateway trên máy khác chỉ nghe `127.0.0.1`, cấu hình HTTPS theo [hướng dẫn kết nối hai máy](03-configure-gateway.md#gateway-qua-tls).

## Sinh nội dung

```powershell
$root = Join-Path $HOME 'voice-content-kit'
$project = Join-Path $root 'projects\video-vi'
$cli = Join-Path $root 'install\0.1.0\bin\contentkit.cmd'

& $cli doctor --config "$project\contentkit.yaml"
& $cli generate --config "$project\contentkit.yaml" --template my-editorial `
  --topic 'Vì sao nên dùng mật khẩu riêng cho mỗi tài khoản?'
```

`doctor` phải báo `ok` cho 3 mục `runs`, `templates` và `gateway`. Các mục media có thể là `unavailable`. Có thể thay `--topic` bằng `--url` hoặc `--file`. Với `--file`, đặt Markdown trong `inputs`.

## Dựng video trên máy khác

Plan nằm ở `data\runs\<run-id>\generation\plan.json`. Chép file này và thư mục `templates\my-editorial` sang máy Linux hoặc macOS đã [chuẩn bị media](04-prepare-media.md), rồi chạy:

```sh
contentkit render --config ./contentkit.yaml \
  --template-path ./my-editorial --plan ./plan.json
```
