---
review_format: "document-review/v1"
title: "Independent review of the voice-content-kit design"
date: "2026-12-03"
verdict: "revise"
scope: "Static review of the design and plan, cross-checked against the source of my-ai-news-video and ai-cli-wrapper, inventory of the Python tarball, and reading of the Orca 17:30 configuration."
type: explanation
audience: [dev, pm]
sources:
  - docs/06-specs/03-portable-kit-design.md
  - docs/07-implementation/06-archive/10-portable-kit-plan.md
last_verified: 2026-12-14
---

# Independent review of the voice-content-kit design

## 1. Overview

**Keep the two-package architecture; the M0 spike can start. Do not yet move Voice UI to the new core or feed the kit's MP4s into the Orca 17:30 schedule.** Node owns the pipeline, media, and artifacts. The Python wrapper owns calling providers over HTTP. The three blockers, by milestone, are handling AI requests whose response is lost, the timing and asset contract for standalone rendering, and handing off the correct MP4 version to the scheduler.

## 2. Documents and scope

- The [design](../06-specs/03-portable-kit-design.md) and [plan](../07-implementation/06-archive/10-portable-kit-plan.md) were cross-checked against the source of both projects.
- The original review session only read source, inventoried the Python tarball, and read the Orca automation configuration. Clean install, provider calls, rendering, and real scheduling have not been verified.

## 3. Findings

### F01 | P0 | M1–M2 need a contract for AI requests with a lost response

**Location:** [Wrapper API](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/api.py#L70), [resume plan](../07-implementation/06-archive/10-portable-kit-plan.md#m2-voice-captions-headless-render-and-recovery).

**Observation:** JSON returns an ID only on success. SSE provides the ID through `run.started`. The wrapper does not yet store results by ID and has no lookup endpoint or duplicate-send guard key.

**Impact:** After a connection loss, `resume` has no basis for knowing how far the provider got. Resending automatically can create a second call.

**Recommendation:** Record an undetermined state after dispatch, keep the ID if one was received, and require an explicit decision before resending. If automatic reconnection is needed, add a lookup and idempotency contract on the wrapper side. Accept three disconnect cases: before `run.started`, after `run.started`, and after the provider finishes but before the client receives the result. Count provider calls and confirm that the plan is committed only when valid.

### F02 | P0 | M4 needs to hand off the correct MP4 version to the scheduler

**Location:** [Scan MP4s and generate suggestions](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L1135), [version identification](../../../create-video-from-md/my-ai-news-video/src/voice/scheduler/native-schedule.mjs#L26), [find title by mtime](../../../create-video-from-md/my-ai-news-video/src/voice/scheduler-publish-metadata.mjs#L113), [save schedule and call publisher](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L1341).

**Observation:** The scheduler scans `out/` directly, identifies versions by basename and mtime, then finds `title*.md` by type, slug, language, and render time. `POST /schedule` can trigger `runTick()` immediately for a native job with `postNow: false`.

**Impact:** Copying over a file can change its mtime and recreate a suggestion for a video that is already scheduled. Publishing the MP4 before the metadata can make automation miss the title or pick up the title of an older render.

**Recommendation:** Make export idempotent by artifact identifier and reject basename conflicts. Prepare metadata first, then rename the MP4 from staging on the same filesystem into `out/`. Accept two videos with the same slug on different dates, `vi` and `en` versions, exporting the same artifact twice, two concurrent exporters, and `scheduled` or `uncertain` jobs. Check the Instagram, Threads, YouTube, and TikTok payloads with a separate store and a fake publisher.

### F03 | P0 | M2–M3 need an asset and timing contract for headless Remotion

**Location:** [Remotion Root](../../../create-video-from-md/my-ai-news-video/src/Root.tsx#L1), [Slide reads timing and assets](../../../create-video-from-md/my-ai-news-video/src/SlideVideo/index.tsx#L134), [proposed renderer manifest](../06-specs/03-portable-kit-design.md#user-provided-templates).

**Observation:** The entry point currently imports three generated manifests. Slide looks up timing, cues, and images through `staticFile()`, can fall back to preview timing, and returns the size from composition constants.

**Impact:** A video can export successfully with wrong timing, missing cues, or ignoring the template's size if only `plan.json` is passed to the old composition.

**Recommendation:** Use a separate headless entry point with a stable composition ID and per-run asset mapping. Define which source determines `width`, `height`, and `fps`. The final render must fail when timing or a required asset is missing. Accept from the tarball with two runs that have same-named assets with different content. Measure video, audio, cues, and duration against the defined frame tolerance, including intro, outro, and pauses.

### F04 | P1 | Switching gateways requires verifying contract, capacity, and two-machine connectivity

**Location:** [Wrapper CLI](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/cli.py#L26), [wrapper API](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/api.py#L22), [stdout limit](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/runner.py#L173), [legacy stream](../../../create-video-from-md/my-ai-news-video/src/voice/gateway-stream-runner.mjs#L99).

**Observation:** The wrapper binds to loopback. `doctor` checks binaries and local credentials. Requests are limited to 12,000 prompt characters and the runner to 2,000,000 bytes of stdout. When slots run out, JSON returns `429` and SSE returns `error: busy` over HTTP 200. The old gateway has its own mechanism that waits for stable output.

**Impact:** Two profiles that both work on a dev machine can still differ in reachable address, stream completion point, and which errors can be retried.

**Recommendation:** Finalize a reverse proxy or tunnel recipe, timeouts per layer, and each adapter's error behavior. Measure the assembled prompt and actual stdout on the M0 fixtures. Test changing to a base URL with a prefix, changing transport, correct workspace/model, slot exhaustion, a truncated stream, and an authorized request from a video machine with no provider CLI. For wrapper SSE, commit only after `run.completed`.

### F05 | P1 | Clean installation needs a dependency matrix by capability

**Location:** [Kit shell](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/kit.sh#L7), [wrapper setup](https://github.com/anhnq15/ai-cli-wrapper/blob/14696b4/src/ai_cli_wrapper/kit.py#L108), [video dependencies](../../../create-video-from-md/my-ai-news-video/package.json#L24), [packaging plan](../07-implementation/06-archive/10-portable-kit-plan.md#m3-package-and-document-setup-on-a-new-machine).

**Observation:** The wrapper tarball already has source, web assets, and `uv.lock`. The host needs `uv`, the provider binary, and separate auth. The Node baseline puts Playwright, the Whisper package, and fonts in `devDependencies`.

**Impact:** A development checkout can hide missing dependencies or depend on old machine paths when installing from a tarball.

**Recommendation:** Finalize the install sources and versions by capability. Use exactly the two checksummed artifacts with a fresh prefix/cache, outside the checkout, with a read-only package directory. Accept on macOS Apple Silicon and Linux x86_64 if support for both is announced. `generate` runs before media is installed. After setup, the local fixture render runs with the network off.

### F06 | P1 | Services and templates need clear data ownership rules

**Location:** [Proposed services and paths](../06-specs/03-portable-kit-design.md#service-module-boundaries), [Template V1](../06-specs/03-portable-kit-design.md#user-provided-templates), [Frame asset fallback](../../../create-video-from-md/my-ai-news-video/src/voice/frameTemplate.mjs#L46).

**Observation:** The document has not finalized the `slide-plan/v1` schema, how to handle duplicate template ID/version, or how to keep snapshots when a pack changes. Legacy Frame has `assetTemplate` pointing to another pack.

**Impact:** Resume can use a different template from the first run. The Frame adapter can miss assets outside the pack when packaging.

**Recommendation:** The pipeline owns ordering, retry, and invalidation policy. The artifact service owns locks and commits. Services receive an immutable per-run context. Snapshot resolved resources, and check containment for prompts, examples, images, fonts, and paths from the plan. The Frame adapter declares dependencies between packs or bundles assets into the pack. Test changing `cwd`, Unicode, spaces, duplicate IDs, and symlinks pointing outside the root.

### F07 | P1 | VieNeu needs three profile branches and captions need to be measured on the final WAV

**Location:** [Current ref branch](../../../create-video-from-md/my-ai-news-video/gen-voice.mjs#L348), [VieNeu helper](../../../create-video-from-md/my-ai-news-video/scripts/vieneu-infer-batch.py#L68), [Whisper](../../../create-video-from-md/my-ai-news-video/sub.mjs#L52), [translated captions](../../../create-video-from-md/my-ai-news-video/sub.mjs#L204).

**Observation:** The Python helper supports `model-default` when both preset and ref are missing, but Node forces a ref if there is no preset. VieNeu enrolls audio directly. Vietnamese captions have Whisper timestamps. English audio with Vietnamese captions uses approximate per-segment timing.

**Impact:** Wrapping the CLI as is can break the `model-default` contract, invalidate the cache wrongly when the ref changes, or output cues that drift after concat and tempo change.

**Recommendation:** Validate the three profiles separately against the pinned model, one ref per batch, with defined behavior for `textPath`. The cache includes the model revision and the hash of the ref content. Test `model-default` and `preset` on a machine without a ref, replace a ref keeping the same name, check that cues are ordered and fall within the final WAV, and that `disabled` runs without Whisper installed but still has timing for the renderer.

### F08 | P1 | Headless Frame still depends on the checkout and writes into the publish destination

**Location:** [Headless and readability](../../../create-video-from-md/my-ai-news-video/render-frame.mjs#L512), [assets and write destination](../../../create-video-from-md/my-ai-news-video/render-frame.mjs#L641).

**Observation:** Frame already uses headless Playwright. The renderer still reads templates relative to `cwd`, takes music, SFX, and outro from `public/`, and writes the final output into `out/`.

**Impact:** Frame can miss assets, lose layout parity, or let the scheduler see an incomplete file.

**Recommendation:** Keep Frame in M4. The adapter must keep layout/readability, audio mix, and the outro rule per template. Finalize which HTML/JS and resources may be loaded. Accept a standard Frame and one template with its own rule with the network off, compare images at scene transition points, check audio and cues, check temporary file cleanup on cancel, and export only after media validation.

### F09 | P1 | Per-run locks do not yet cover the cache and export destination

**Location:** [Caption temp directory](../../../create-video-from-md/my-ai-news-video/sub.mjs#L97), [voice cache write](../../../create-video-from-md/my-ai-news-video/gen-voice.mjs#L723), [checkpoint plan](../07-implementation/06-archive/10-portable-kit-plan.md#m2-voice-captions-headless-render-and-recovery).

**Observation:** The caption baseline uses a shared `cwd/temp` directory and has a branch that deletes the whole directory. Voice writes directly into the cache. The plan has not finalized the cross-process lock mechanism or what happens when a process dies.

**Impact:** Parallel runs can read an incomplete cache, delete each other's files, or contend for the same export destination.

**Recommendation:** Use per-run staging, commit after validation, and define lock reclamation rules. Test two processes running `resume` on the same ID, two runs sharing a cache, and stopping mid-write then restarting. Changing the ref reruns only voice, captions, and render. Changing style reruns only render when narration and timing still match.

## 4. Document cross-check

- M2/M3 accept headless Slide. Frame, Tour, Ads, and specialized branches move over in M4 with their own fixtures. [Scope of the first release](../06-specs/03-portable-kit-design.md#scope-of-the-first-release), [milestone table](../07-implementation/06-archive/10-portable-kit-plan.md#order-and-handoff-conditions)
- The `/pipeline` adapter covers A–Z. Manual, batch, and `/stop` still need their own parity. The UI reads SSE `/logs` with `PIPELINE_RESULT`; legacy Slide returns a Studio link, while the UI uses `video` to open `/frame-video`. Fixtures are needed for both result kinds before bringing Slide MP4 into the UI. [Legacy pipeline](../../../create-video-from-md/my-ai-news-video/gen-pipeline.mjs#L364), [UI reads SSE](../../../create-video-from-md/my-ai-news-video/voice-ui.html#L2849), [stop by section](../../../create-video-from-md/my-ai-news-video/voice-ui.mjs#L2072)
- The Orca configuration was confirmed during the review session. The automation **Lên lịch video theo giờ đề xuất** (schedule videos at the suggested times) is enabled daily at **17:30 `Asia/Ho_Chi_Minh`**, on the main checkout. The prompt calls `scripts/schedule-suggested-videos.mjs` with Node by absolute path. The script uses the loopback Voice UI, rechecks the suggested time, then submits the schedule. [Script Orca calls](../../../create-video-from-md/my-ai-news-video/scripts/schedule-suggested-videos.mjs#L3)

## 5. Suggested improvements

- Pin the engine for each job at acceptance time. Turning off the rollout flag changes only the path of new jobs. Replay requests and SSE from fixtures to test the old UI, including reconnect, stop, two concurrent jobs, and per-stage error display.
- Keep the current automation, checkout, port, and schedule data during the core migration. Run handoff tests with a separate store/publisher. After rollback, old schedules are still readable, already scheduled videos are still excluded from suggestions, and fixture payloads still keep `postNow: false`.

## 6. Challenge questions

| Question | Evidence to prepare |
|---|---|
| When an AI response is lost, what does the client rely on to decide whether to resend? | Results of the three disconnect cases and the provider call count. |
| Can the kit render from the exact tarball on a clean machine? | Install logs and MP4 probes from two machines, fixtures with same-named assets and defined durations. |
| Do repeated export and rollback keep the 17:30 schedule intact? | Before/after suggestion snapshots, four-platform payloads through a fake publisher, and results of reading the old schedule. |

## 7. Action plan

1. M0 measures the workload and finalizes the gateway, template, renderer, and export identifier contracts.
2. M1–M3 accept each service with fixtures, then install the two artifacts independently on a clean machine. The first release focuses on Vietnamese Slide and checks `generate`, `render`, and `resume` through the packaged entry point.
3. M4 enables Slide on a trial workspace. Confirm A–Z, manual, batch, SSE, and rollback. Move each remaining mode after parity, and enable export separately after it passes the scheduler fixtures.

## 8. References

The review's sources are the two documents, the source locations cited in each finding, the existing `ai-cli-wrapper-kit-0.1.0.tar.gz` tarball, and the automation configuration read through the Orca CLI.
