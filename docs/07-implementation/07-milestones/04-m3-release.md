---
title: M3 · Install from two release artifacts
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M3 · Install from two release artifacts

Release 0.1.0 is assembled from `voice-content-kit-0.1.0.tgz` and `ai-cli-wrapper-kit-0.1.0.tar.gz`. The release script uses `npm pack` and `kit.sh build`, checks that the wrapper still uses the baseline's exact `uv.lock`, then writes `SHA256SUMS`. The Node archive carries the install lockfile, all schemas, sample templates and assets, the Python helper, the media setup recipe, and the Remotion entry point. Fonts and the platform-specific compositor are installed from the dependencies in the lockfile.

| Test | Evidence |
|---|---|
| Node install smoke test | `npm test` passes 30 tests. `npm run test:pack` installs with a separate npm cache, confirms Remotion loads `ws` 8.23.1, bundles the renderer, uses the CLI on a read-only package, and checks that the starter template is still editable. `resume` keeps a single call to the fixture provider. |
| Same machine | Installed both archives into a temporary directory outside the checkout with fresh npm and uv caches on macOS arm64. Node 22.23.4, wrapper Python 3.13.5, uv 0.8.0. `doctor` passes all three required checks. `generate` from the URL `https://example.com/` stores the correct final URL. The fixture workspace runs both JSON and SSE. |
| Separate machines | Used separate Linux arm64 containers for Node 24.22.1, wrapper Python 3.12, and nginx 1.31.4. A private network is open only to the test containers. A client with a read-only filesystem and its own data directory, without provider or media binaries, calls successfully through a test CA TLS and the `/gateway` prefix. The Codex stub on the gateway confirms the workspace and the `fixture-slide` model. |
| Contract over the network | `doctor` confirms permission for workspace `m3`. The authentication, workspace permission, and schema cases return HTTP 401, 403, and 422 respectively. Running out of slots returns 429 for JSON and SSE `busy`. Timeout returns 504 for JSON and SSE `timeout`. The test sets a provider limit of 3 seconds, a proxy wait of 8 seconds, and a client maximum wait of 10 seconds. |
| Media | Prepared a new Python 3.12.11 venv, installed VieNeu 3.2.3 and ONNX Runtime 1.24.4, re-downloaded the model/codec into a separate cache, and downloaded a fresh Chrome Headless Shell 154.0.8037.57. FFmpeg/FFprobe 8.1.1 from the host. During render, only the loopback network is kept for the browser. |
| Render result from the tarball | The MP4 has H.264 1080×1920 at 30 fps, 371 frames, and AAC 48 kHz. FFprobe measures 12.366667 seconds of video and 12.366 seconds of audio. Two images with the same basename give RGB pixels `[22,51,83]` and `[254,0,0]` at second 4. `resume` keeps the SHA-256 of the MP4 unchanged. |

The separate Python cache was supplemented with a PyPI wheel downloaded in advance because the direct download was slow. The installer from the tarball runs with that cache and the model snapshot already downloaded into the separate cache.

Acceptance of both topologies uses a fixture provider with a separately generated bearer key. Linux arm64 was tested in the role of content generation client and gateway in containers. Media was tested on macOS arm64. Linux x86_64, WSL2, and a real provider over a TLS route belong to environments not yet verified in M3.

## Reproduce

1. Run `bash scripts/build-release.sh ../ai-cli-wrapper ./dist`. Check the checksums and follow the [setup guide](../../01-setup/05-install-release.md) to separate the install prefix from the data directory.
2. Use the Python from the installed wrapper to run `scripts/check-m1-wrapper.py --cli /path/to/contentkit-install/bin/contentkit --url https://example.com/`. The command uses the real wrapper with a fixture provider and a temporary loopback port.
3. To test the proxy, set `CONTENT_AI_TOKEN` to a test key in each fixture process and run the commands below. Use the wrapper's Python on the gateway machine. Configure the proxy and internal CA according to the setup guide, then run the Node command on the video machine. Create a new data directory for each attempt because `init` avoids overwriting.
4. Prepare media on the video machine, cut external network access, and keep loopback. From the installed CLI, render the bundled template's `examples/plan.json`, then save the `ffprobe` result. You can use a copy of the template that holds a `domain-card.png` with a different color to check the images of two runs at the image scene frame.

```sh
/path/to/wrapper/.venv/bin/python scripts/serve-m3-gateway-fixture.py fixtures/m0/slide/plan.json
```

```sh
NODE_EXTRA_CA_CERTS=/path/to/test-ca.pem node scripts/check-m3-client.mjs \
  /path/to/contentkit-install/bin/contentkit https://gateway.example.internal/gateway \
  ./m3-data
```
