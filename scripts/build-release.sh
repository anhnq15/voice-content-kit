#!/usr/bin/env bash
set -euo pipefail

repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
wrapper="$(cd -- "${1:-"$repo/../ai-cli-wrapper"}" && pwd -P)"
destination="${2:-"$repo/dist"}"
wrapper_archive=ai-cli-wrapper-kit-0.1.0.tar.gz
wrapper_lock_sha=09f3c8f1b04bddcb50fcf0bda1c0f1b94c8188f8f7b52999a67137d092f153f5

stage="$(mktemp -d)"
trap 'rm -rf -- "$stage"' EXIT
UV_PROJECT_ENVIRONMENT="$stage/wrapper-venv" "$wrapper/kit.sh" build --output "$stage"
lock_sha="$(tar -xOf "$stage/$wrapper_archive" ai-cli-wrapper-kit-0.1.0/uv.lock | shasum -a 256)"
if [[ "${lock_sha%% *}" != "$wrapper_lock_sha" ]]; then
  echo 'The wrapper lockfile differs from the validated 0.1.0 baseline.' >&2
  exit 1
fi
node "$repo/scripts/pack-release.mjs" "$stage" > "$stage/pack.json"
kit_archive="$(node -p 'require(process.argv[1])[0].filename' "$stage/pack.json")"
(
  cd "$stage"
  shasum -a 256 "$kit_archive" "$wrapper_archive" > SHA256SUMS
)
mkdir -p -- "$destination"
cp -- "$stage/$kit_archive" "$stage/$wrapper_archive" "$stage/SHA256SUMS" "$destination/"
