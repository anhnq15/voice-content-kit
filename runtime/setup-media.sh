#!/usr/bin/env bash
set -euo pipefail

runtime="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
if [[ "$#" -ne 1 || -z "${HF_HOME:-}" || -n "${HF_HUB_CACHE:-}" ]]; then
  echo 'Usage: HF_HOME=/absolute/path/to/dedicated/cache bash setup-media.sh /path/to/venv (unset HF_HUB_CACHE)' >&2
  exit 1
fi
case "$HF_HOME" in /*) ;; *) echo 'HF_HOME must be absolute.' >&2; exit 1 ;; esac
venv="$1"
uv venv --allow-existing --python 3.12.11 "$venv"
uv pip install --python "$venv/bin/python" --requirements "$runtime/media-requirements.txt"
"$venv/bin/python" "$runtime/cache-media.py"
