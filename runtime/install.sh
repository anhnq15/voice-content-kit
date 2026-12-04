#!/usr/bin/env bash
set -euo pipefail

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ ! -f runtime/release-lock.json ]]; then
  echo 'Extract a release built with scripts/build-release.sh before running this installer.' >&2
  exit 1
fi

cp -- runtime/release-lock.json package-lock.json
npm ci --omit=dev --ignore-scripts --no-audit --no-fund --engine-strict
mkdir -p bin
ln -sfn ../src/app/cli.mjs bin/contentkit
printf 'Installed %s/bin/contentkit\n' "$(pwd -P)"
