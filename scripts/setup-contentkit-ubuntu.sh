#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 ]]; then
  echo 'Usage: bash setup-contentkit-ubuntu.sh ARCHIVE_DIRECTORY [INSTALL_ROOT]' >&2
  exit 2
fi
if [[ $(uname -m) != x86_64 || $EUID -eq 0 ]]; then
  echo 'Run this script as your regular user on Ubuntu amd64. It uses sudo for apt.' >&2
  exit 1
fi

archives=$(cd -- "$1" && pwd -P)
root=$(realpath -m -- "${2:-$HOME/voice-content-kit}")
kit="$root/install/0.1.0"
gateway="$root/gateway/ai-cli-wrapper-kit-0.1.0"
project="$root/projects/video-vi"
node_release=node-v24.24.0-linux-x64
node_archive="$node_release.tar.xz"
node_url=https://nodejs.org/dist/v24.24.0
node_dir="$root/tools/$node_release"
uv_dir="$root/tools/uv/bin"
media_venv="$root/tools/media-venv"
stage=''
downloads=$(mktemp -d)
cleanup() {
  rm -rf -- "$downloads"
  if [[ -n "$stage" ]]; then rm -rf -- "$stage"; fi
}
trap cleanup EXIT

(
  cd "$archives"
  sha256sum -c SHA256SUMS
)
sudo apt-get update
sudo apt-get install -y --no-install-recommends ca-certificates curl xz-utils ffmpeg libsndfile1 bubblewrap

mkdir -p "$root/install" "$root/gateway" "$root/projects" "$root/cache" "$root/tools"
if [[ ! -x "$node_dir/bin/node" ]]; then
  curl -fsSL "$node_url/$node_archive" -o "$downloads/$node_archive"
  curl -fsSL "$node_url/SHASUMS256.txt" -o "$downloads/SHASUMS256.txt"
  (
    cd "$downloads"
    awk -v archive="$node_archive" '$2 == archive' SHASUMS256.txt | sha256sum -c -
  )
  tar -xJf "$downloads/$node_archive" -C "$root/tools"
fi
if [[ ! -x "$uv_dir/uv" ]]; then
  curl -fsSL https://astral.sh/uv/0.8.0/install.sh -o "$downloads/install-uv.sh"
  UV_INSTALL_DIR="$uv_dir" UV_NO_MODIFY_PATH=1 sh "$downloads/install-uv.sh"
fi

export PATH="$node_dir/bin:$uv_dir:$kit/bin:$PATH"
export HF_HOME="$root/cache/huggingface"
export PLAYWRIGHT_BROWSERS_PATH="$root/tools/browser"
export UV_PYTHON=3.12.11

if [[ ! -x "$kit/bin/contentkit" ]]; then
  mkdir -p "$kit"
  tar -xzf "$archives/voice-content-kit-0.1.0.tgz" --strip-components=1 -C "$kit"
  bash "$kit/runtime/install.sh"
fi
if [[ ! -f "$gateway/kit.sh" ]]; then
  tar -xzf "$archives/ai-cli-wrapper-kit-0.1.0.tar.gz" -C "$root/gateway"
fi
npx --yes playwright@1.66.0 install --with-deps chromium --only-shell
browser=$(find "$PLAYWRIGHT_BROWSERS_PATH" -type f \( -name chrome-headless-shell -o -name headless_shell \) -executable -print -quit)
if [[ -z "$browser" ]]; then
  echo 'Chromium Headless Shell was not found after installation.' >&2
  exit 1
fi
bash "$kit/runtime/setup-media.sh" "$media_venv"

if [[ ! -e "$project" ]]; then
  stage=$(mktemp -d "$root/projects/.video-vi.XXXXXX")
  contentkit init --dir "$stage"
  # YAML escapes a literal single quote inside a single-quoted path by doubling it.
  browser_yaml=${browser//\'/\'\'}
  cat > "$stage/contentkit.yaml" <<EOF
schemaVersion: 1
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
      timeoutSeconds: 150
      stream: false
tools:
  ffmpegBin: /usr/bin/ffmpeg
  ffprobeBin: /usr/bin/ffprobe
  browserBin: '$browser_yaml'
tts:
  defaultProfileByLanguage: {vi: narration}
  profiles:
    narration:
      engine: vieneu
      language: vi
      pythonBin: ../../tools/media-venv/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      voice: {kind: model-default}
captions: {mode: segment, language: vi}
EOF
  sed -i 's/width: 1080, height: 1920, fps: 30/width: 720, height: 1280, fps: 24/' "$stage/templates/my-editorial/template.yaml"
  mv -T -- "$stage" "$project"
  stage=''
fi

{
  printf 'export PATH=%q:"$PATH"\n' "$node_dir/bin:$uv_dir:$kit/bin"
  printf 'export HF_HOME=%q\n' "$HF_HOME"
  printf 'export UV_PYTHON=%q\n' "$UV_PYTHON"
} > "$root/env.sh"

if [[ ! -f "$gateway/wrapper.toml" ]]; then
  mkdir -p "$root/gateway/workspace"
  bash "$gateway/kit.sh" setup --workspace "$root/gateway/workspace" --workspace-id content-generation --provider codex --install-clis
  sed -i 's/^max_parallel = 2$/max_parallel = 1/' "$gateway/wrapper.toml"
fi
printf 'Ready at %s\nProject config: %s\nNext: run kit.sh login codex in %s\n' "$root" "$project/contentkit.yaml" "$gateway"
