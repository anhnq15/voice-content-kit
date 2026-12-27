---
title: Install Voice Content Kit from a release package
type: how-to
audience: [dev, ops]
sources:
  - package.json
  - scripts/build-release.sh
  - scripts/pack-release.mjs
  - runtime/install.sh
last_verified: 2026-12-26
---

# Install Voice Content Kit from a release package

## Two artifacts

The release maintainer runs these steps from a Voice Content Kit checkout. The script accepts only a wrapper with the verified `uv.lock`, which is commit `14696b4` of the `ai-cli-wrapper` repo. Export this commit to a separate directory, then build. Replace `/path/to/ai-cli-wrapper` with the wrapper checkout on your machine.

```sh
wrapper_src="$(mktemp -d)"
git -C /path/to/ai-cli-wrapper archive 14696b4 | tar -x -C "$wrapper_src"
bash scripts/build-release.sh "$wrapper_src" ./dist
```

`./dist` contains 2 archives and `SHA256SUMS`. If the script reports `The wrapper lockfile differs from the validated 0.1.0 baseline.`, the wrapper checkout is at a different commit. Do not change the hash in `scripts/build-release.sh` until you have verified the new wrapper version.

Commit `14696b4` cannot yet look up a submitted call by `attemptId` or select an account within a provider. A machine that needs these 2 features must run a Gateway from a newer wrapper version. The Studio release packages the Gateway with its own configuration and does not go through this script.

Copy the two archives and the accompanying `SHA256SUMS` file to the machines you want to install on. Verify the checksums against the list provided by the release maintainer. Each machine needs only the archive of the component it runs.

```sh
shasum -a 256 -c SHA256SUMS
mkdir -p ./contentkit-install
tar -xzf voice-content-kit-0.1.0.tgz --strip-components=1 -C ./contentkit-install
bash ./contentkit-install/runtime/install.sh
export PATH="$PWD/contentkit-install/bin:$PATH"
```

The installer uses npm and the registry during installation. It restores the lockfile inside the archive and runs `npm ci` to pin transitive dependencies too, including `ws` 8.23.1, which Remotion loads. Use a separate install directory for each version. After installation, the CLI can run with a read-only package directory. Put config, inputs, cache, and output in a separate data directory.

| Capability | Components and reference versions |
|---|---|
| `generate` | Node.js 22.23.4 on macOS arm64, Node 24.22.1 on the Linux arm64 client. The schema and templates are in the archive. [Node.js](https://nodejs.org/en/download) |
| Gateway | Wrapper 0.1.0 with the bundled `uv.lock`. Python 3.13.5 and uv 0.8.0 are the macOS reference versions. The provider CLI and authentication live on the gateway host. [uv](https://docs.astral.sh/uv/) |

## After installation

Run `contentkit init --dir ./my-content` to create a sample configuration. Choose a [gateway](03-configure-gateway.md) if you need to generate content, or [prepare media](04-prepare-media.md) if you already have a plan to render.

Platform-specific guides are in [Ubuntu Server](06-ubuntu-server.md) and [Windows](07-windows.md).
