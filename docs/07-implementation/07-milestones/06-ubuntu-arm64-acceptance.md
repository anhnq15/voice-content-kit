---
title: Ubuntu ARM64 acceptance in OrbStack
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# Ubuntu ARM64 acceptance in OrbStack

This acceptance case belongs to the portable kit release milestone and uses a Linux ARM64 machine in OrbStack. It is historical evidence for the milestone and states the build that was tested.

## Acceptance on Ubuntu 24.04 ARM64 in OrbStack

On an Apple Silicon Mac, use the default ARM64 machine. Package into a separate directory to tell the build from the current checkout apart from the previously built 0.1.0 builds.

```sh
# At the repo root on the Mac
bash scripts/build-release.sh ../ai-cli-wrapper ./dist/acceptance-m4
orb create ubuntu:noble contentkit-acceptance
orb -m contentkit-acceptance
```

In Ubuntu, install Node.js 24.22.1, the `linux-arm64` build.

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

Copy the two archives and `SHA256SUMS` to the Linux machine's disk. OrbStack exposes Mac files under `/mnt/mac`, for example `/mnt/mac/Users/<mac-user>/.../dist/acceptance-m4`. After transferring the files, run the following commands in the directory containing the archives.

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

To accept content generation, use a [gateway on the same machine](../../01-setup/03-configure-gateway.md#gateway-on-the-same-machine) or a [gateway over TLS](../../01-setup/03-configure-gateway.md#gateway-over-tls). If installing on the same machine, extract the wrapper, create a separate workspace directory, and install uv and the Codex CLI before running `kit.sh setup`. Set `workspaceId`, `provider`, `baseUrl`, and `tokenEnv` in `my-content/contentkit.yaml` to match the gateway configuration. Run `doctor`, then `generate` as above, and check `generation/script.md` and `generation/metadata.json` in the run directory.

To accept Slide rendering, also install uv and run the commands below in Ubuntu. Playwright provides the Linux ARM64 build of headless Chromium and installs the required system libraries.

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

Keep `HF_HOME` set when running the CLI. Add the [media configuration](../../01-setup/04-prepare-media.md#export-slide-video) to the YAML, with `tools.browserBin` as the absolute path to `browser/chromium_headless_shell-1208/chrome-linux/headless_shell` under `$HOME/contentkit`. Set `tts.profiles.narration.pythonBin` to `./.venv-media/bin/python`, and choose `voice: {kind: model-default}` and `captions: {mode: segment, language: vi}`.

```sh
contentkit render --config ./my-content/contentkit.yaml \
  --template editorial-vertical \
  --plan ./install/templates/editorial-vertical/examples/plan.json \
  --output ./my-content/exports/fixture.mp4
ffprobe -v error -show_streams -of json ./my-content/exports/fixture.mp4
```

The render case uses an existing plan and works with the gateway off. After both `generate` and `render` pass, use `contentkit run --config ./my-content/contentkit.yaml --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'` (the topic means "What are example domains for?") to check both steps in one run.

Results on a fresh OrbStack machine using Ubuntu 24.04.5 ARM64, Node 24.22.1, Python 3.12.11, Playwright 1.58.2 headless Chromium, and FFmpeg 6.1.1. The gateway was installed from the wrapper tarball and called a fixture provider. Both `generate` and `run` passed, and `resume` kept the MP4 hash and provider call count unchanged. The sample render step ran in a network namespace with only loopback, with the model and codec cache downloaded at pinned revisions and then copied to the machine. FFprobe measured H.264 1080×1920, 30 fps, 383 frames, and 48 kHz AAC.
