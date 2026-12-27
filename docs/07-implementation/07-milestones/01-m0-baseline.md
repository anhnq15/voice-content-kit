---
title: M0 · voice-content-kit baseline
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M0 · voice-content-kit baseline

Milestone M0 has the Slide V1 schema, URL/text/Slide/Frame fixtures, a valid Codex response, and reference WAV and MP4. The macOS Apple Silicon environment has run media offline with cached models. Inventorying a Linux x86_64 machine and pinning the Codex model name for release acceptance are still open.

## Source snapshots

| Source | Compared snapshot |
|---|---|
| Video | `87f26b21a55d1881cd088311d0c0c59d04023591`. The worktree reports two deleted files, [docs/portable-content-kit-design.md](../../06-specs/03-portable-kit-design.md) and [docs/portable-content-kit-plan.md](../06-archive/10-portable-kit-plan.md). The baseline code files were read from this worktree. |
| Wrapper | The checkout has no Git metadata. The M0 reference is `dist/ai-cli-wrapper-kit-0.1.0.tar.gz` with SHA-256 `e7a05b4b0d1b3e0e96db2a7e5c4f3092a7105845c0a47ffe00f96898435c6567`. `pyproject.toml`, `uv.lock`, `api.py`, `config.py`, `runner.py`, and `kit.py` in the tarball match the checkout byte for byte. The repository that manages the wrapper source must be settled before releasing another version. |
| VieNeu | Checkout `04044e1b8f822f946bafb2c88b716459f4164152`, SDK `3.2.3`, ONNX Runtime `1.24.4`. Turbo model `61b85e3d937fbbacb387714180e8182823512523`. MOSS ONNX codec cache `ceff0d0749bfb3fa2d61149794ec6feef0d1e1ae`. |

## Gateway and prompt budget

The source for all four payloads is the [fixture summary](../../../fixtures/m0/source.txt) and the verified URL. Slide V1 uses a condensed prompt, a compact schema, one sample plan, and the source. The three legacy payloads are built from the prompt concatenation expressions in the two generators, with a URL input, no repo directive, no optional assets, and a small HTML brief. These numbers apply to this fixture. [Fixture URL](https://example.com/), [IANA description](https://www.iana.org/help/example-domains)

| Payload | Unicode code points | UTF-8 bytes | Wrapper demo |
|---|---:|---:|---|
| Slide V1 | 3,480 | 3,749 | HTTP 200, SSE completed |
| Slide legacy | 23,617 | 25,581 | HTTP 422 |
| Frame plan legacy | 16,028 | 19,344 | HTTP 422 |
| Frame HTML legacy with the fixture template | 10,797 | 12,687 | HTTP 200, SSE completed |

The demo confirms that 12,000 `ệ` characters are accepted and 12,001 characters return 422. M1 uses Slide V1 and checks the budget after assembling the full schema, example, and source. M4 needs to slim down the Frame plan, then remeasure each template and the HTML payload with inlined source. The 2,000,000-byte stdout limit, the 120-second timeout, and the 1,800-second ceiling belong to the wrapper. The legacy client defaults to 3,600 seconds, while the Slide generator passes 600 seconds.

With one slot and a subprocess fixture, a concurrent request returns 429 via JSON, or HTTP 200 and `error: busy` via SSE. A configured 1-second timeout returns 504 via JSON or `error: timeout` after `run.started`. A subprocess that exceeds the stdout threshold returns `error: output_limit`. When the connection drops around the time of sending, M1 must keep the attempt in `dispatch_unknown` if the result cannot be verified. `run.started` only assigns an ID. Committing a plan requires `run.completed` and a valid schema.

One authenticated request through the wrapper, with the temporary workspace `m0` and the native Codex CLI 0.173.0, returned a [valid plan](../../../fixtures/m0/slide/live-plan.json) with 1,613 bytes of content. `run.started` at 0.5 ms, the first delta at 13.185 seconds, and `run.completed` at 13.828 seconds. The measurement point is ASGI, so the numbers confirm that the real provider ran with workspace permission, while the two-machine socket/proxy belongs to M3. The CLI uses the default model, and the wrapper's SSE announces only the provider.

## Observed legacy artifacts

The names below are the `vi` variants. Modes that support `en` insert `.en` before the first extension of the content file name. Stickman, Algo, and Mixed go through the Slide family with their own schema/layout.

| Mode | Stage order in the baseline | Artifacts to compare |
|---|---|---|
| Slide, Stickman, Algo, Mixed | config → voice → word-sync → sync | `video-config.json`, `audio.wav`, `audio.slides.json`, `audio.json`, `title.md`, Studio composition. The config carries layout, order, narration, captions, and metadata. |
| Tour | HTML/config → voice → word-sync → sync | HTML, `html-tour.config.json`, `audio.tour.wav`, `audio.tour.slides.json`, `audio.tour.json`, `title.tour.md`, and Studio composition. Keep the walkthrough's camera/bbox. |
| Ads | config → voice → word-sync → sync | `ads.config.json`, `audio.ads.wav`, `audio.ads.json`, `audio.ads.subs.json`, `title.ads.md`, and Studio composition. Keep the voice profile and composition parameters. |
| Frame | plan/HTML → voice → word-sync → render | `frame.config.json`, self-contained HTML per frame ID, `audio.frame.wav`, `audio.frame.slides.json`, `audio.frame.json`, `title.frame.md`, `out/<leaf>-vi-frame.mp4`. Keep readability, template, audio mix, and outro. |
| Manim | plan → verify → voice/timeline → scene/policy → render | `manim.plan.json`, `manim.verify.json`, `audio.manim.wav`, `manim.timeline.json`, `scene.py`, `scene.validation.json`, `render.raw.mp4`, `title.manim.md`, final MP4. |

## Schema and timeline

The [Slide V1 schema](../../../src/contracts/slide-plan.v1.schema.json) fixes Vietnamese for content and narration, title/description/hashtags metadata, and scenes with a `title`, `bullets`, or `image` layout. Semantic checks require unique scene IDs and that `assetId` exists in the resolved catalog. The caption profile keeps its own language. The fixtures include a self-made [Slide pack](../../../fixtures/m0/slide/template.yaml) and [Frame pack](../../../fixtures/m0/frame/template.json).

- Use integer sample counts from the final WAV after concat, tempo change, and normalization. An interval is `[startSample, endSample)`, in scene order and within the WAV. Intro, outro, and gap padding use whole frame counts. In the 48 kHz/30 fps fixture, each frame is 1,600 samples, the intro is 15 frames, the gap 6 frames, and the outro 15 frames.
- In M2, for a boundary point `sample`, take `ceil(sample × fps / sampleRate)` to determine the first frame at or after the boundary. During a gap, keep the previous scene's layout and end the cue by timestamp. Take `ceil(lastEndSample × fps / sampleRate) + outroFrames` as the total frame count and pad the audio to the end of the last frame. For FPS rates that do not divide the sample rate evenly, convert the cumulative frame position to the nearest sample to keep the error below one sample at each boundary.
- The [reference timing](../../../fixtures/m0/slide/reference-timing.json) and [per-segment cues](../../../fixtures/m0/slide/reference-captions.srt) record the 11.00-second WAV run. The FFmpeg reference MP4 has H.264 1080×1920, 30 fps, 330 frames, 11.00 seconds of AAC 48 kHz, and a `mov_text` subtitle track. The MP4's color background is used to compare tracks and duration. Checking layout, assets, and the Remotion composition belongs to M2.
- Whisper.cpp 1.9.1, medium model, took about 29.87 seconds on CPU for the WAV above. The three recognized intervals are 0–2.48, 2.48–5.84, and 5.84–10.44 seconds, while the WAV has speech from 0.50, 2.70, and 6.10 seconds according to the manifest. This Whisper result is a segment-level transcription. The word-level cue gate in M2 needs to check the aligner and timestamps separately.
- Three VieNeu runs on the same sentence produced 48 kHz mono WAVs. The default model is 4.80 seconds long, the Phạm Tuyên preset 5.60 seconds, and reference 5.12 seconds. Reference uses a WAV generated by the default model and moves the preprocessed file into the spike's temporary area. The SDK currently warns that the watermark is missing the `resemble-perth` dependency. The WAVs and model exist only on the machine that ran them.

## Scheduler and playback

The proposed V1 export identity for M4 is `SHA-256(UTF8(JSON.stringify(["contentkit-export/v1", mp4Sha256, metadataSha256])))`. The two input hashes are taken from the bytes of the validated files. A reservation uses the pair of target workspace and artifact ID. The lookup slug is `<tên-ascii>-<16 ký tự hex đầu của artifact ID>` (ASCII name, then the first 16 hex characters of the artifact ID), with the full ID checked in the reservation and every conflict rejected. The Slide basename is `<slug>-<vi|en>.mp4`. Modes with a legacy suffix use `<slug>-<vi|en>-<mode>.mp4`. Export metadata under the corresponding name: first line title, second line hashtags, the rest is the description. Commit the metadata before renaming the MP4, take the mtime from the reservation, and reuse it on repeated export.

The [suggestions snapshot](../../../fixtures/m0/voice-ui/scheduler-suggestions.json) goes through a temporary `JobStore` and the baseline's `suggestSchedule` with a fixed clock. The test confirms that the time slot names come from the API, the two `scheduled`/`uncertain` videos are excluded, manually excluded items remain in `excluded`, and the loader finds the title by the mtime cutoff. The [Studio SSE](../../../fixtures/m0/voice-ui/slide-studio.sse) records the old contract and the [MP4 SSE](../../../fixtures/m0/voice-ui/slide-mp4.sse) records the target contract. The player currently builds the `/frame-video` URL from the slug. M4 must confirm Slide playback and the fixture publisher before enabling export.

## Runtime and distribution

| Capability | Observed on macOS 26.7.3 arm64 | Packaging decision |
|---|---|---|
| AI/content | Node 25.9.0, Python wrapper 3.13.5, uv 0.8.0 | The wrapper is released independently; the operator installs the provider CLI and auth. Use the accepted Node LTS for releases. |
| Voice | Python media 3.12.11, pinned VieNeu/ONNX/codec, FFmpeg/FFprobe 8.1.1 | The Python helper ships with the kit after source code rights are confirmed. The operator installs the runtime, model, and cache. The Turbo model version is currently published under Apache 2.0. [Model card](https://huggingface.co/pnnbao-ump/VieNeu-TTS-v3-Turbo) |
| Caption | whisper.cpp 1.9.1, medium model SHA-256 `6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208` | The operator installs the binary/model per profile. |
| Render | Remotion 4.0.462, Playwright-pinned Chromium headless 148.0.7778.96, cache revision 1223 available. Fontsource Be Vietnam Pro 5.2.8, OFL 1.1. | Settle the Remotion usage terms before release. Keep copyright/OFL when embedding fonts. [Remotion terms](https://www.remotion.dev/license) |
| Templates and branding | The video repo declares `UNLICENSED`. Frame has a per-pack NOTICE. The M0 fixtures use self-made HTML, text, and color images. | Package fixtures and inventoried templates. Music, logos, images, voice refs, data, and model cache stay on the host or have separately confirmed usage rights. |
| Second machine | The local Docker daemon reports `linux/arm64`. | No inventory or run on Linux x86_64 yet. M3 needs to check the intended architecture before announcing support. |

## Reproduce

Run from the repo root. Results on the running machine are written under `.scratch/m0`.

```sh
node scripts/m0-fixtures.mjs
PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/m0-wrapper.py
python3 scripts/m0-media.py ../VieNeu-TTS/.venv/bin/python \
  ../create-video-from-md/my-ai-news-video/scripts/vieneu-infer-batch.py
whisper-cli -m ../create-video-from-md/my-ai-news-video/whisper.cpp/ggml-medium.bin \
  -l vi -ng -ojf -of .scratch/m0/media/whisper -f .scratch/m0/media/audio.wav
```

Measure the real provider with `scripts/m0-wrapper.py --live /path/to/native/codex /path/to/auth.json` after generating the prompt, using the wrapper's Python as above. The command uses credentials in a temporary provider home, sends a prompt containing public data, and writes only the plan and measurements. The native Codex provider needs a path to a binary that runs inside the wrapper's isolated environment.
