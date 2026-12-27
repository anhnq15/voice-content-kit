---
title: M2 · Headless Slide video
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M2 · Headless Slide video

`run` goes from source to MP4. `render` uses a plan committed in the run or imports a plan JSON from a file. `resume` uses the source snapshot, template, media configuration, and reference audio recorded in the run. When an AI call is in the `dispatch_unknown` state, the CLI needs `--resend-unknown` to make a new attempt. [CLI configuration](../../../README.md)

## Media contract

- VieNeu creates one WAV per scene through a JSONL batch. FFmpeg applies tempo, normalizes loudness, then converts the voice to 48 kHz mono PCM. The timeline is recorded in samples on the final WAV. At 30 fps, the M0 policy allots 15 intro frames, 6 frames between scenes, and 15 outro frames. The first scene covers the intro, the preceding scene covers each pause, and the last scene covers the outro.
- `segment` captions, or existing translations passed to CaptionService, use approximate per-scene timing. `word` takes timestamps from Whisper.cpp on each scene's portion of the final WAV. `disabled` still produces timing. The M2 CLI accepts Vietnamese voice and captions.
- The `editorial-slides` composition takes size and fps from the manifest, frame count from timing, and PNG, JPEG, or WebP images from the template snapshot. The MP4 uses H.264 and AAC. Cues are displayed in the frame and kept as JSON/SRT in the checkpoint. `ffprobe` compares frame count, duration, size, and audio track, with a tolerance of at most one frame after accounting for AAC padding.
- Each run has its own media checkpoint. Runs sharing a cache can reuse voices and the Remotion bundle. Locks check the PID on the same machine, hashes are checked before a checkpoint is reused, and the MP4 file is published atomically in the destination directory. TTS, captions, and render have independent slots per local cache. The gateway wrapper manages AI capacity. M2 export uses the kit's MP4 path.

## Verified environment

macOS arm64, Node 25.9.0, Python 3.12, VieNeu 3.2.3, ONNX Runtime 1.24.4, FFmpeg/FFprobe 8.1.1, Remotion 4.0.548, Chrome Headless Shell, and Whisper.cpp 1.9.1 with the multilingual model `ggml-small.bin`. The bundle packages the Be Vietnam Pro 5.2.8 font. VieNeu reads Turbo revision `61b85e3d937fbbacb387714180e8182823512523` and ONNX codec revision `ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae` from a prepared cache. M3 accepts clean installation, creating release artifacts, and two-machine configuration. The repo override pins `ws` at 8.23.1. A direct install from the M2 tarball still resolves 8.21.0 per Remotion's dependencies; the patch needs to go into the release packaging process. [ws advisory](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

## Results

`npm test` passes 30 tests. The tarball smoke test checks the Remotion bundle from the installed prefix and the content generation CLI commands.

| Test case | Result |
|---|---|
| M0 Slide fixture | 1080×1920, 30 fps, 330 frames. Video and audio were both 11.00 seconds long in the comparison. |
| Public URL through the wrapper | `https://example.com/` through the reader and baseline wrapper with a fixture provider. MP4 1080×1920, 30 fps, 332 frames. Video 11.066667 seconds, audio 11.066 seconds. Resume keeps one AI attempt. |
| Voice and captions | Model default, the Phạm Tuyên preset, and two reference audio contents at the same path all export MP4. One preset run produced 39 Whisper cues. With captions off, the WAV and timeline still serve the render. |
| Trial install from the Node tarball | Installed into a temporary prefix containing spaces, then ran the CLI outside the checkout. The fixture MP4 from the install has 332 frames. Video 11.066667 seconds and audio 11.066 seconds. |
| Checkpoints and assets | Changing a color creates only a new render checkpoint. Changing the reference audio content creates new voice, caption, and render checkpoints. Two templates with a same-named `domain-card.png` give different RGB pixels in the image scene's frame. |
| Recovery and file export | A second CLI is rejected while a process is rendering the same run. SIGTERM cancels the stage and resume exports again from the committed plan. The test uses SIGKILL while writing the cache/staging MP4 and verifies that no partial file is published. Two exporters contending for one destination commit only one content. |

## Reproduce

```sh
npm ci
npm test
npm run test:pack
node src/app/cli.mjs render --config /path/to/contentkit.yaml \
  --plan ./fixtures/m0/slide/plan.json --template-path ./fixtures/m0/slide
```

Use a media configuration file with absolute runtime paths, in JSON format, for the URL → MP4 test below. The script merges this configuration into a temporary project with a loopback wrapper and a fixture provider.

```sh
env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/check-m1-wrapper.py \
  --url https://example.com/ --media-config /path/to/media.json
```

For `word` captions, download `ggml-small.bin` into the media cache directory outside the run and check SHA-256 `1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b`. Use that path for `captions.modelPath` and `whisper-cli` 1.9.1 for `tools.whisperBin`. [Revision-pinned Whisper.cpp model](https://huggingface.co/ggerganov/whisper.cpp/blob/c521a4b02f422512d734391fdf08bb08c0862f68/ggml-small.bin)

```sh
node scripts/check-m2-media.mjs /path/to/media.json /path/to/cache/ggml-small.bin
```

The script prints the path of the temporary directory containing the MP4, checkpoint, and fixture config. The media commands use a model cache prepared in advance. The URL test through the wrapper needs network access to read the public source.
