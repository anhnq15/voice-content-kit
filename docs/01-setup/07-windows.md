---
title: Package and generate content on Windows
type: how-to
audience: [dev, ops]
sources:
  - runtime/install.ps1
  - scripts/build-release.sh
  - package.json
  - src/services/host-lock.mjs
last_verified: 2026-12-26
---

# Package and generate content on Windows

On Windows, use the kit only to package it and to generate content with `generate`. The `run`, `render`, and `prepare-voice` commands cannot render video, because the render lock supports only Linux and macOS. They stop with the error `lock_recovery_blocked` and the message `Unable to determine host bootId on platform win32`. When voice and media tools are configured on the machine, `run` stops only after it has called the AI, so do not use this command on Windows.

The machine needs Node.js 24, npm, and the URL of an AI gateway it can reach. To get an MP4, move the plan to an [Ubuntu machine](06-ubuntu-server.md) or a Mac in the last step.

## Directories

```text
~/voice-content-kit/
  source/                        Checkout used for the build
  dist/                          voice-content-kit-0.1.0.tgz
  install/0.1.0/                 Extracted release, node_modules, and bin/contentkit.cmd
  projects/video-vi/
    contentkit.yaml              Gateway configuration
    inputs/                      Markdown and source files
    templates/my-editorial/      Prompts, sample plan, and assets
    data/runs/<run-id>/          Manifest, plan, script, and metadata
```

## Build and install

Put the checkout in `source`. If you use portable Node, add the directory that contains `node.exe` and `npm.cmd` to the PowerShell `PATH`.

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

If PowerShell blocks local scripts, call the script with `powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File`. When you upgrade, extract into a new `install` directory and keep the existing `projects` directory.

## Configure the gateway

In `contentkit.yaml`, replace the `ai` section that `init` created. The sample below uses a Chat Completions-compatible gateway. If you use `ai-cli-wrapper`, use the [wrapper YAML sample](03-configure-gateway.md#choose-a-gateway) instead.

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

Set the root URL, without `/v1/chat/completions`. Provide `CONTENT_AI_TOKEN` through the process environment. If a gateway on another machine listens only on `127.0.0.1`, configure HTTPS as described in [connecting two machines](03-configure-gateway.md#gateway-over-tls).

## Generate content

```powershell
$root = Join-Path $HOME 'voice-content-kit'
$project = Join-Path $root 'projects\video-vi'
$cli = Join-Path $root 'install\0.1.0\bin\contentkit.cmd'

& $cli doctor --config "$project\contentkit.yaml"
& $cli generate --config "$project\contentkit.yaml" --template my-editorial `
  --topic 'Vì sao nên dùng mật khẩu riêng cho mỗi tài khoản?'
```

`doctor` must report `ok` for the 3 entries `runs`, `templates`, and `gateway`. Media entries can be `unavailable`. You can replace `--topic` with `--url` or `--file`. With `--file`, put the Markdown in `inputs`.

## Render video on another machine

The plan is at `data\runs\<run-id>\generation\plan.json`. Copy this file and the `templates\my-editorial` directory to a Linux or macOS machine with [media prepared](04-prepare-media.md), then run:

```sh
contentkit render --config ./contentkit.yaml \
  --template-path ./my-editorial --plan ./plan.json
```
