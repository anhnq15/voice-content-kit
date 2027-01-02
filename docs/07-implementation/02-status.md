---
title: Voice Content Kit implementation status
type: reference
audience: [dev]
sources:
  - tests/v01-cli-contract.test.mjs
  - tests/v02-ai-reconcile.test.mjs
  - tests/v03-collect.test.mjs
  - tests/v04-dedup-history.test.mjs
  - tests/v05-render-artifact.test.mjs
  - tests/v06-cleanup.test.mjs
  - tests/v08-github-trending.test.mjs
  - tests/v09-news-collectors.test.mjs
  - tests/v10-html-tour.test.mjs
  - tests/v11-frame-renderer.test.mjs
  - tests/v12-ads-renderer.test.mjs
  - tests/v13-frame-chibi.test.mjs
  - tests/v07-chromium-reader.test.mjs
  - tests/v15-visual-baseline.test.mjs
  - tests/v16-presenter-zone.test.mjs
  - tests/frame-library-media.mjs
  - tests/v14-template-parity.test.mjs
  - tests/v26-frame-library-ai.test.mjs
  - tests/v27-voice-part-cache.test.mjs
  - tests/ai-routing.test.mjs
  - tests/v19-studio.test.mjs
  - tests/v30-content-profile.test.mjs
  - tests/v33-trend-topic.test.mjs
  - tests/v34-brand-profile.test.mjs
  - tests/v35-visual-style.test.mjs
  - tests/v41-overlay-layout.test.mjs
  - tests/render-window.test.mjs
last_verified: 2027-01-01
---

# Voice Content Kit implementation status

As of 2027-01-02, a generated Tour no longer shows made-up shell commands. `tourThemeFor` skips the `terminal` theme, which asks for a `$ command` line on every tile, when the source has no command (`hasCommands` in `src/services/content-units.mjs`), and `page-prompt.md` of both Tour templates allows only commands that stand in the script. Found in a real `weekly-chips` video, where all five commands were invented. The prompt hashes in `fixtures/visual/tour-prompt-classic.json` were renewed for this change.

As of 2027-01-02, `slide-mixed-a` no longer draws the closing line of a stick figure scene or the source line under the narration caption, and never shows `input.txt` as a source ([V36 open point](05-tasks/22-V36.md#open-points)). Verified with `tests/v36-paper-style.test.mjs` and `npm run test:fast` (498 passed, 1 skipped) on macOS.

As of 2027-01-01, `main` has [V43](05-tasks/29-V43.md): `run`, `generate` and `trends analyze` take `--guidance`, `ai-profiles` reports `supportsGuidance`, and `publish-meta.json` of a guided run holds `guidanceDigest` and `guidanceIds`. Verified with fixtures; deployed to `anhnq-sv` on 2027-01-01. `main` of `social-publish-kit` has the matching `publish-meta/v1` copy. Deploy Studio and Publisher before this kit.

As of 2027-01-01, `main` has [V42](05-tasks/28-V42.md): every export writes `durationSeconds` and the scene `narration` into `publish-meta.json`. Verified with fixtures; deployed to `anhnq-sv` on 2027-01-01. `main` of `social-publish-kit` has the matching schema copy. Deploy Studio and Publisher before this kit.

## Content lineup and visuals (`V28` to `V41`) · 2027-01-01

All 14 kit tasks of the [content lineup and visual plan](../../../content-studio-ui/docs/07-implementation/11-content-lineup-and-visual-plan.md) are implemented, merged into `main`, and deployed to `anhnq-sv` on 2027-01-01 as `0da914c`. No schedule uses the new options yet. `tests/render-window.test.mjs` also passes on that Ubuntu host with its own Chromium. Without the new options and settings, the kit keeps the fixed Short length, the template's own logo and end video, and the `classic` style. The fixes of `V28` and `V40`, and the heading fix of `V36`, apply to every run.

Final test results: 807 passed, 0 failed, 1 skipped (Linux only) over the fast tier, all render files and the Frame library, with Chrome Headless Shell 158 on macOS; the package smoke test passed. The counts in the table were taken on the branch of each task.

After the merge with channel insights, `debedd4` corrected the narration length estimate: it now counts text as it is spoken, so a CVE identifier no longer counts as one word and CVE-heavy scripts no longer fail under `durationPolicy: content`. Test results on that merge (`7b3547d`): 808 passed, 0 failed, 1 skipped (Linux only) over the fast tier and all render files; the package smoke test passed.

| Task | What it adds | Commits | Evidence on macOS |
|---|---|---|---|
| [`V28`](05-tasks/14-V28.md) | CVE history check, CVE text filter, prompt limits | `5f473ed`, `f5b39ba`, `ba87a78`; merge `be5ee42` | `test:fast` 254 passed, 1 skipped; `v14` 37 passed |
| [`V29`](05-tasks/15-V29.md) | Short length that follows the content | `a33d275`, `ec1c039`; merge `3395980` | `test:fast` 319 passed, 1 skipped; `v10`, `v11`, `v12` passed. `V29-H` not run |
| [`V30`](05-tasks/16-V30.md) | Content profile and `templates recommend` | `99cb453`, `979e5d6`; merge `1270b2a` | `tests/v30-content-profile.test.mjs`: 20 labeled snapshots and the ranking cases pass |
| [`V31`](05-tasks/17-V31.md) | Weekly digests, `cve-weekly`, even text budget | `ae71289`, `85de729`; merge `20862a5` | Digest and collector cases pass with a fake network and clock |
| [`V32`](05-tasks/18-V32.md) | `github-compare` and the `repo-howto` angle | `9e9ac64`, `b3b0590`; merge `cf8685c` | Cases pass with a fixture of the GitHub hosts |
| [`V33`](05-tasks/19-V33.md) | A series from a trend topic | `4b525bd`, `18665f9`; merge `da4bd58` | `test:fast` 435 passed, 1 skipped |
| [`V34`](05-tasks/20-V34.md) | Channel logo, label, hashtags and end video | `8b2f515`, `0e9e1ae`; merges `11c306e`, `2d1220a` | `tests/v34-brand-profile.test.mjs` 33 passed, 1 skipped with Chrome Headless Shell |
| [`V35`](05-tasks/21-V35.md) | Visual style files and dark Slide tokens | `3ddd624`, `09a3f32`, `e74d5bc`, `0935ea3`; merge `128a4ac` | 11 clips, 614 frames equal before and after in the `classic` style; 22 cases passed |
| [`V36`](05-tasks/22-V36.md) | Paper Slide tokens and the heading fix | `4156cba`, `084c14c`, `270b147`; merge `5199e6f` | Eight clips equal before and after the token move. The heading fix then changes the quiz, timeline and logos scenes on purpose |
| [`V37`](05-tasks/23-V37.md) | Generated Tour tokens | `4533fab`, `9e39028`, `8f3e08e`; merge `2212c60` | The `classic` page prompts are byte-identical to the earlier ones; rendered Tour cases pass |
| [`V38`](05-tasks/24-V38.md) | The `swiss` style and style suggestions | `e99ee7e`, `9311c87`, `dd75e1c`, `1908ece`; merge `5199e6f` | Automated cases only. `V38-R`, ten real Tour pages, not run |
| [`V39`](05-tasks/25-V39.md) | Three pack styles and six design library styles | `a996b22`, `dfea7c6`, `039658a`; merge `5199e6f` | Automated cases only |
| [`V40`](05-tasks/26-V40.md) | YouTube key check, failure reasons, `series plan` crash fix | `9c6cc18`, `a034d7f`; merge `3529943` | `test:fast` 272 passed, 1 skipped; render tier 101 passed |
| [`V41`](05-tasks/27-V41.md) | Caption and logo position per Frame template | `83196b0`, `731bc86`; merge `11c306e` | 9 clips, 1,670 frames, lowest SSIM 0.9991 against the earlier code; `test:frame-library` 48 passed |

Two more changes came with these tasks:

- `9bfb3ed` (merge `2725eb6`) lowers the minimum `targetSeconds` in `series-plan.v1` from 60 to 45. Studio has the same schema from its task `S36`.
- `0f4d8ad` (merge `79b72df`) opens the render browser with a window larger than the video. Full Chrome used its default 756×556 window and could capture a frame before the caption and the logo near the bottom were painted. The fault and the fix were measured on macOS only.

**Not run**

- Any render on the Ubuntu host. Before the first render with this version, run the check in [Choose the browser](../01-setup/04-prepare-media.md#choose-the-browser) there.
- Real AI answers, the real NVD, GitHub and YouTube APIs, and real feeds and trend links.
- `V29-H`, which compares planned and measured lengths after seven days of real runs.
- `V38-R`, the [measurement of ten real Tour pages](05-tasks/24-V38.md#measuring-real-tour-pages). It costs 20 to 60 AI calls and needs the owner's approval. Studio keeps new styles out of automatic selection for Tour until it passes.
- A check of the logo place on a phone, under the buttons of TikTok and Reels ([`V34`](05-tasks/20-V34.md#open-point)).

**Known on desktop Chrome for Mac.** Use Chrome Headless Shell for the render tests. 

The rollout steps, the owner's decisions and the minor findings that were left open, for both repos, are in the Studio status page under [work left after the merge](../../../content-studio-ui/docs/07-implementation/02-status.md#remaining-work-after-the-deploy).

## Summary up to 2026-12-31

As of 2027-01-01 (on `main` as `503b940`, deployed to `anhnq-sv`):
- Added `src/services/media/speech-normalize.mjs` (`normalizeSpeechText`, `SPEECH_NORMALIZER_VERSION`, `SPOKEN_VERSION_PROMPT_GUIDANCE`) and wired it into `buildVoice` (`src/services/media/voice.mjs`) and voice cache keys (`src/pipeline/video.mjs`) so VieNeu reads dotted versions (`2.13.0` → `2 chấm 13 chấm 0`), version ranges (`6.0.0-8.4.3` → `6 chấm 0 chấm 0 đến 8 chấm 4 chấm 3`), slash-separated numeric versions (`xx/yy/zz` → `xx suyệt yy suyệt zz`), CVE IDs (`CVE-2026-162744` → `CVE 2026, 1 6 2 7 4 4`), and hyphenated technical IDs/filenames cleanly without spoken "gạch nối" (hyphen)/"gạch ngang" (dash)/"dash", while preserving original `plan.scenes[].narration` for on-screen captions.
- Updated narration prompts across `src/services/generation.mjs`, `src/services/media/frame-ai.mjs` (`buildFrameNarrativeReviewPrompt`), and all 6 template prompts (`slide-mixed-a`, `editorial-vertical`, `html-tour-generated`, `repo-tour`, `frame-ai`, `repo-frame`) to forbid reciting long version lists or raw GHSA/hyphenated filenames aloud and summarize multi-version lists on screen instead.
- Verified locally (`tests/speech-normalize.test.mjs`, `tests/v27-voice-part-cache.test.mjs`, `tests/docs-reference.test.mjs` **10/10**; `npm run test:fast` **247 pass / 0 fail / 1 Linux-only skip**) and verified spoken output directly against VieNeu's `vieneu_utils.phonemize_text.normalize_to_chunks_v3` on `anhnq-sv` using the live 2027-01-01 CVE run (`70a54a1e-1ef5-4f53-89ab-7e7024b200f1`).

As of 2026-12-31 (`c83ae32`, deployed to `anhnq-sv` in `studio-cef8b2c-c83ae32-20261231T085414`):
- `frameNarrativePolicy` (`src/services/media/frame-ai.mjs`) now respects explicit `contentMode` (`short` 120–180s, `long`, `short_series`, `editorial`) even when `adFilter: true` (retaining the 45s default only when no explicit duration mode is set) and `generate.mjs` runs early TTS duration validation right after the `plan` phase for `adFilter` templates so out-of-range drafts repair before `frame.html`/render.
- `cve.mjs` detects untagged safe remediation URLs (commit/PR/release/changelog/advisory, excluding exploit/PoC/gist/submit hosts) for fresh NVD API v2 CVEs published within 24h before NVD assigns reference tags.
- `tech24.mjs` and `weekly.mjs` raise the `fetchArticles: 'if_needed'` enrichment threshold to `MIN_ENRICHED_SNIPPET_CHARS = 600` (keeping `MIN_READABLE_CHARS = 80` for readiness) so short RSS teasers (e.g., BBC Technology) fetch full article text while long RSS feeds skip redundant HTTP fetches.
- Verified locally (`v01`, `v02`, `v04`, `v09`, `v23`, `v24`, `v25`, `v26`, `docs-reference` **60/60** pass including `V24-G`, `npm run test:pack` **878 files**) and live on `anhnq-sv` (`tech24` BBC `cm933gg8dwl2o`: `reader=http`, `textBytes=3117`; `cve` NVD 24h: ready items detected with patch commit URLs while unverified CVEs remain `needs_review`).

As of 2026-12-30, local changes add [V27](05-tasks/13-V27.md) on top of the V26 parallel update: a resumed Frame AI wave now reconciles every `dispatch_unknown` attempt into its own frame (the previous code could write the recovered page of one frame into another), the Gateway dispatch rules live in one function, narration parts are cached one by one, voice and captions are prepared while pages are generated, and `run.json` records attempt and video stage timings. Verified locally with fixtures; on `main`, not deployed, and not run against a real Gateway. Open: chunked generation for Long mode, a golden check for `CONTENTKIT_RENDER_CONCURRENCY` above 1, and live timing measurements on `anhnq-sv`.

As of 2026-12-30, local updates extend [V26](05-tasks/12-V26.md) (baseline deployed at `8c76234`) with **parallel `frame.html` and `frame.review` execution** (`serviceParallelCapacity` querying `ai-cli-wrapper` `GET /v1/service/parallel`, auto-scaling up to `min(8, maxParallel)` or `CONTENTKIT_FRAME_CONCURRENCY`, serialized `run.json` checkpoints, shared lazy Chromium audit session `createFrameAuditSession`, and partial-wave resume) plus Short `frameNarrativePolicy` tuning (`7–9` frames at `tempo 1.3–1.5`). Verified locally: `tests/v26-frame-library-ai.test.mjs` + `v01`/`v02`/`v04`/`v23–v25`/`docs-reference` (**49/49**), `v11` `frame-ai`/`repo-frame` (**4/4**), `v05`/`v08` (**16/16**), and `npm run test:pack` (**878 files**). Parallel update not yet committed/pushed or deployed to `anhnq-sv`.

As of 2026-12-29, V17–V25 and the template changes are on main at `7a32820`. The owner handles live acceptance separately. Previous checks are retained as historical evidence.

The first table summarizes capabilities. The "Task log" section records each task's commit, environment, and evidence.

| Milestone or capability | Status | Evidence and scope |
|---|---|---|
| [V22 channel feedback](05-tasks/08-V22.md) | Local fixture | Verified script prompt and conflict on a changed focus. `npm test` passed 337/339, skipped one Linux-only test and failed V12-A04 with a local Remotion connection reset. V12-A04 passed in isolation. The deployed kit at `6026096` does not advertise the new capability yet. |
| Frame wave reconciliation, per-part voice cache, stage timings (`V27`) | Verified locally with fixtures | `npm run test:fast` 238 passed, 1 skipped; render tier (`v05`, `v10`–`v16`) 99 passed. `tests/v26-frame-library-ai.test.mjs` has two resume cases for attempts with an unknown outcome; `tests/v27-voice-part-cache.test.mjs` covers the part cache. `run/v2` gains optional `attempts[].task`, `attempts[].finishedAt`, and `video.timings`. [V27](05-tasks/13-V27.md) |
| Frame AI 4-phase per-frame HTML for 27 library templates & parallel HTML/review (`V26`) | Verified locally (parallel update pending deploy) | Base V26 (`8c76234`) upgraded 27/28 `templates/frame-library/*` packs (keeping `frame-logo-outro` static and `frame-story-mascot` untouched) to 4-phase `frameAi` while keeping `frameLibrary` Gallery preview, golden SSIM, and legacy snapshot compatibility. Local update adds parallel `frame.html` + `frame.review` execution (`serviceParallelCapacity` via `GET /v1/service/parallel`, auto-scaled up to `min(8, maxParallel)` / `CONTENTKIT_FRAME_CONCURRENCY`, serialized `run.json` checkpoints, shared lazy Chromium session `createFrameAuditSession`, partial-wave resume) and tunes `frameNarrativePolicy` to `7–9` frames for Short/editorial videos. Verified locally: `v26` + `v01`/`v02`/`v04`/`v23–v25`/`docs-reference` (**49/49**), `v11` `frame-ai`/`repo-frame` (**4/4**), `v05`/`v08` (**16/16**), `npm run test:pack` (**878 files**). Optional follow-up: opening Chibi `ZonePresenter` on 22 Standard packs; deploy parallel update to `anhnq-sv`. [V26](05-tasks/12-V26.md) |
| Studio `round-robin` failover & `usage_limit_exceeded` dedup release | Verified locally | `resolveAiAccountProfiles` now accepts rotated multi-target `round-robin` lists (`1..64` targets, keeping legacy single-target compatibility) so a `429 usage_limit_exceeded` or provider error fails over to backup accounts in the same run; `PRE_EFFECT_FAILURE_CODES` adds `usage_limit_exceeded`, `rate_limited`, `account_unavailable`, `disabled`, and `not_authenticated` when `releaseOnVerifiedPreEffectFailure` is enabled. Verified locally with 80/80 passing across `tests/ai-routing.test.mjs`, `tests/v02-ai-reconcile.test.mjs`, `tests/v04-dedup-history.test.mjs`, `tests/trends-analyze.test.mjs`, and `tests/docs-reference.test.mjs`. Not yet committed/pushed or deployed to `anhnq-sv`. |
| Agent permission for generation | Verified locally | Tested workspace matching, explicit read-only policies and JSON/SSE with three fixture CLIs. npm test passed 318 cases and skipped the Linux Chromium sandbox case on macOS. No production deployment or live model calls. |
| Episodic short series (`V25`) | Verified locally | Added `series-plan/v1` schema validation, `contentkit series plan` (AI decides `1..maxEpisodes`, Repair-First, `--request-id` idempotency, `series_single_episode` warning) and `contentkit series show`, plus `--series-id` / `--episode-index` on `run`/`generate` with per-episode duration gates (`120–180s` for Ep `1..N-1`, `60–180s` for final Ep `N`), bridge/hook prompt guidance, `artifact-manifest.v1` `series` metadata, and `episodeScope` in `history.db` dedup keys (schema v1 preserved). Verified in `tests/v25-short-series.test.mjs`, `tests/docs-reference.test.mjs` and regression group (80/80 passed). V25 and CLI reference checks passed 6/6 on 2026-12-28. Full macOS suite had 316 passes, one Linux-only skip and one failure (V13-A02, Chromium launch SIGABRT). V13-A02 passed on isolated retry. No push or deployment. |
| Repair-First for content gates (`V23`) and Short/Long content modes (`V24`) | Verified locally | `generate.mjs` repairs content-gate errors (`invalid_plan`, `duration_out_of_range`) on the active provider first before failover, while infrastructure/account errors (including HTTP 429 `usage_limit_exceeded`) fail over immediately. Aligned `templates/repo-tour/page-prompt.md` (`8–14` tiles). Added `contentMode` (`short` 120–180s across all sources/templates with TTS measurement + repair; `long` 5–15 min with multi-page `html-tour` pagination ≤14 tiles/page and `scenes.maxItems = 120`). Verified in `tests/v23-repair-first.test.mjs`, `tests/v24-content-modes.test.mjs`, `tests/docs-reference.test.mjs` and full suite (315 passed, 0 failed, 1 skipped V07). Not yet committed/pushed or deployed to `anhnq-sv`. |
| Per-workspace Gateway timeout and long-wait HTTP transport | Verified locally | `workspaceWaitSeconds` reads `/v1/workspaces/timeout` when `CONTENTKIT_WORKSPACE_TIMEOUT=1` (+60s grace) and falls back to the local profile. Requests waiting >240s use `node:http`/`node:https` (`requestWithoutHeaderTimeout`) to avoid undici's 300s `headersTimeout`. Verified in `tests/v02-ai-reconcile.test.mjs` (207 fast tests pass). Not yet deployed to `anhnq-sv`. |
| GitHub Trending with uploaded Chibi | Verified locally | CLI, dedup, V08 and docs tests passed (26). Live render pending. |
| M0: baseline | Evidence recorded | [Snapshot, contract, and fixtures](07-milestones/01-m0-baseline.md). |
| M1: content | Core verified | [M1 acceptance](07-milestones/02-m1-core.md) records the schema, Gateway, and CLI. |
| M2: Slide | Headless render verified | [M2 acceptance](07-milestones/03-m2-video.md) records Vietnamese, timing, and MP4. |
| M3: release package | Packaged build tested | [M3 acceptance](07-milestones/04-m3-release.md) and [OrbStack ARM64](07-milestones/06-ubuntu-arm64-acceptance.md) record the test environments. |
| M4: legacy integration | Passed on fixtures within the recorded scope | [M4 acceptance](07-milestones/05-m4-legacy-integration.md) records the bridge, export, and the rollout items still open. |
| Content Studio V1 | Deployed, verified with fixtures | V01 through V13 cover source collection, dedup, AI reconciliation, receipts, and cleanup. Still to verify: switching real AI accounts and restoring media files, profiles, and the DB together. [V1 specification](../06-specs/01-voice-kit-v1.md) |
| Chibi for Slide and HTML Tour | Verified in the checkout | macOS, 90 tests and a trial tarball install. Vertical MP4 with VieNeu voice; the highlight frame follows the narration. [How to generate Slide content](../01-setup/04-prepare-media.md#slide-with-chibi) · [How to generate HTML Tour content](../01-setup/04-prepare-media.md#html-tour-with-chibi) |
| Visual comparison with the original Voice UI (V15) | Verified and merged via `78a0b2e` | Slide, HTML Tour, `repo-frame`, and the 28 Frame library packs are compared with legacy `87f26b2` reference images using SSIM, threshold 0.90 per frame. [Plan and differences](05-tasks/02-ui-parity-and-chibi.md) · [Results on `anhnq-sv`](07-milestones/07-ui-parity-anhnq-sv.md) · [Reference images](../02-architecture/05-video-layout.md#golden-frames-for-comparison-with-the-original-voice-ui) |
| Chibi presenter zone (V16) | Verified and merged via `78a0b2e` | Chibi stands in the bottom band y 1536–1920 on all four renderers and points at the element's measured box, and a page that intrudes into this band is blocked with `layout_violation`. A library pack enables Chibi only when it declares `presenterZone`. [Usage](../02-architecture/05-video-layout.md#chibi-presenter-zone) |
| Chibi for Frame | Verified in the checkout and tarball | macOS, 108 tests and a tarball smoke test (`113 files`). Supports the 3-beat template and the A/B 3-pose template synchronized to the narration cues. [How to generate Frame content with Chibi](../01-setup/04-prepare-media.md#frame-with-chibi) |

When you update the status, link to the acceptance case, the run environment, and the corresponding merge SHA.

## Task log

| `taskId` | Status | Spec SHA | Merge SHA | Test environment | Evidence |
|---|---|---|---|---|---|
| [`V01`](06-archive/01-V01.md) | accepted | `2d53471` | `5bda30e` | macOS, Node v25.9.0 (`npm test`) | 40/40 pass (`V01-A01`–`V01-A04` + regression), [tests/v01-cli-contract.test.mjs](../../tests/v01-cli-contract.test.mjs) |
| [`V02`](06-archive/02-V02.md) | accepted | `2d53471` | `f45b55b` | macOS, Node v25.9.0 (`npm test`) | 52/52 pass (`V02-A01`–`V02-A05` / `VCK-A03` + regression), [tests/v02-ai-reconcile.test.mjs](../../tests/v02-ai-reconcile.test.mjs) |
| [`V03`](06-archive/03-V03.md) | accepted | `2d53471` | `0d48188` | macOS, Node v25.9.0 (`npm test`) | 46/46 pass (`V03-A01`–`V03-A05` / `VCK-A01` HTTP/RSS), [tests/v03-collect.test.mjs](../../tests/v03-collect.test.mjs) |
| [`V04`](06-archive/04-V04.md) | accepted | `2d53471` | `f082f73` | macOS, Node v25.9.0 (`npm test`) | 60/60 pass (`V04-A01`–`V04-A05` / `VCK-A02` + regression), [tests/v04-dedup-history.test.mjs](../../tests/v04-dedup-history.test.mjs) |
| [`V05`](06-archive/05-V05.md) | accepted | `2d53471` | `eaf04f7` | macOS, Node v25.9.0 (`npm test`, Remotion + `ffmpeg`/`ffprobe` + `flock`) | 77/77 pass (`V05-A01`–`V05-A05` / `VCK-A04` + regression), [tests/v05-render-artifact.test.mjs](../../tests/v05-render-artifact.test.mjs) |
| [`V06`](06-archive/06-V06.md) | accepted | `2d53471` | `6c61ec5` | macOS, Node v25.9.0 (`npm test`) | 83/83 pass (`V06-A01`–`V06-A05` / `VCK-A05` + regression), [tests/v06-cleanup.test.mjs](../../tests/v06-cleanup.test.mjs) |
| [`V08`](06-archive/07-V08.md) | accepted | `2d53471` | `7fedddc` | macOS, Node v25.9.0 (`npm test`) | 65/65 pass (`V08-A01`–`V08-A04` + regression), [tests/v08-github-trending.test.mjs](../../tests/v08-github-trending.test.mjs) |
| [`V09`](06-archive/08-V09.md) | accepted | `2d53471` | `4c79cb1` | macOS, Node v25.9.0 (`npm test`) | 71/71 pass (`V09-A01`–`V09-A04` + regression), [tests/v09-news-collectors.test.mjs](../../tests/v09-news-collectors.test.mjs) |
| [`V10`](06-archive/09-V10.md) | accepted | `2d53471` | `6e66b94` | macOS, `npm test` and `npm run test:pack`, independent review APPROVE | 86/86 pass. `V10-A01`–`V10-A04` check the legacy `87f26b2` camera, offline media, missing assets, and cancel/resume with real Chromium. A read-only tarball can bundle both Slide and Tour. [Acceptance case](../../tests/v10-html-tour.test.mjs) · [Tour guide](../01-setup/04-prepare-media.md#render-html-tour-from-a-snapshot) |
| [`V12`](06-archive/11-V12.md) | accepted | `2d53471` | `407f877` | macOS, Node v25.9.0, `npm test` and `npm run test:pack`, independent review APPROVE | 95/95 pass and tarball smoke test passed. `V12-A01`–`V12-A04` check offline Ads render, the `ads-default` profile, layout, preflight, and cancel/resume. [Acceptance case](../../tests/v12-ads-renderer.test.mjs) · [Ads guide](../01-setup/04-prepare-media.md#render-ads-and-the-ads-default-profile) |
| [`V11`](06-archive/12-V11.md) | accepted | `2d53471` | `31fd60f` | macOS, Node v25.9.0, `npm test` and `npm run test:pack`, independent review APPROVE | 102/102 pass and tarball smoke test passed (`voice-content-kit-0.1.0.tgz`, 107 files). `V11-A01`–`V11-A04` check offline Frame render, pack dependencies, asset precedence by `assetsDir`, BGM/SFX mixing, frame-accurate outro joining, and cancel/resume. [Acceptance case](../../tests/v11-frame-renderer.test.mjs) · [Frame guide](../01-setup/04-prepare-media.md) |
| [`V13`](06-archive/13-V13.md) | accepted | `2d53471` | `d4dc1ec` | macOS, Node v25.9.0, `npm test` and `npm run test:pack`, independent review APPROVE | 108/108 pass and tarball smoke test passed (`voice-content-kit-0.1.0.tgz`, 113 files). `V13-A01`–`V13-A05` check content generation and render of 3-beat/A-B 3-pose Frame with Chibi, pose/highlight sync <= 1 frame, preflight, palette-only changes, and regression of Slide/HTML Tour/regular Frame. [Acceptance case](../../tests/v13-frame-chibi.test.mjs) · [Frame with Chibi guide](../01-setup/04-prepare-media.md#frame-with-chibi) |
| [`V07`](06-archive/14-V07.md) | accepted on the test environment | `ef7ac5c` | `c7a7a66` | macOS, Node v25.9.0 and a test Ubuntu 24.04 ARM64, Node v24.18.1 | 115 pass, one Linux case skipped on macOS. Ubuntu ran all 8/8 V07 cases with Chromium and Bubblewrap, including the S03 lock, pre-DNS limits, RSS fallback, and Unicode content preservation. [Acceptance case](../../tests/v07-chromium-reader.test.mjs) · [Reader configuration](../01-setup/03-configure-gateway.md#read-public-pages-that-need-javascript) |
| `V15` visual comparison with legacy | verified and merged | `df8367c` | `78a0b2e` | macOS, Node v25.9.0, Chrome 159; `anhnq-sv` Ubuntu 26.04.1, Node v24.24.0, Chrome for Testing 160 | macOS: Slide 8/8 frames passed (lowest 0.9246), Tour 9/9 frames passed excluding 3 `knownDifference` frames (lowest 0.9509), `repo-frame` 8/8 (lowest 0.9003), library 28/28 packs (average 0.9592). `anhnq-sv`: the results and the two fixed bugs are recorded in the [acceptance report](07-milestones/07-ui-parity-anhnq-sv.md). [tests/v15-visual-baseline.test.mjs](../../tests/v15-visual-baseline.test.mjs) |
| `V16` presenter zone | verified and merged | `df8367c` | `78a0b2e` | macOS, Node v25.9.0; `anhnq-sv` for `tests/v16-presenter-zone.test.mjs` and `tests/v13-frame-chibi.test.mjs` | `npm test` 185 passed, 1 Linux case skipped; `npm run test:frame-library` 48 passed; `npm run test:pack` passed (842 files). Task 5.2 edge cases: when the target is hidden, not yet shown, or off-screen, Chibi stays `neutral` on Slide, Tour, and Frame; a library pack with text below the character image stops the render with `layout_violation`. [tests/v16-presenter-zone.test.mjs](../../tests/v16-presenter-zone.test.mjs) |
| `V17` Studio version | verified with fixtures and merged | `dc57772` | `1e298ba` | macOS, Node 25, gateway and VieNeu fixtures | V17 cases read and create child drafts, prepare and play WAV by hash, reuse WAV when captions are off, and finish deleting a draft after an interruption. [Specification and scope](05-tasks/03-V17.md) |
| `V18` AI account routing | merged and verified locally | `1c7745a` | `1e298ba` | macOS, Node v25.9.0 | Regression at `7ab4eca` passed 195 cases, skipping the Chromium case that runs only on Linux. [Specification](05-tasks/04-V18.md) |
| `V18-A04` AI configuration from Studio | merged, verified with local fixtures | `574c082` (baseline) | `02b39a5` | macOS, Node v25.9.0 | `npm test` passed 195 cases, skipping one Chromium case that runs only on Linux. The final changes were checked separately with 12/12 routing and CLI contract cases, including draft regeneration and replay. Pending a test with a real provider on the synchronized release. [Gateway guide](../01-setup/03-configure-gateway.md#choose-an-account-within-a-provider) |
| `V18-A05` account list routing | merged, verified with local fixtures | `02b39a5` (baseline) | `d1705d7` | macOS, routing and CLI contract tests | 13/13 passed, including failover across two accounts of the same provider and one other provider. Pending acceptance with real accounts. [V18 specification](05-tasks/04-V18.md) |
| [Slide: mixed content profile and opening layouts](05-tasks/01-video-template-parity.md#addition-on-2026-12-20-the-two-missing-slide-options) | verified | `78a0b2e` | commit on `main` on 2026-12-20, the same commit as this line; the Studio commit is on `main` of `content-studio-ui` | macOS, Node v25.9.0, Chrome 159; Studio verified with Playwright Chromium | `video-settings/v1` has `mixedProfile`, the `Hỗn hợp A` (Mixed A) prompt receives the original version's instructions, and new Slide runs rotate `hero` `repo-card` → `big-stat` → `terminal`. Three 360×640 MP4s give three different opening frames. Voice Kit `npm test` 189 passed, 1 Linux case skipped; `npm run test:pack` passed. Studio `npm test` 91/91, the browser shows the field only for Slide `Hỗn hợp A` and sends `videoSettings.mixedProfile`. [tests/v14-template-parity.test.mjs](../../tests/v14-template-parity.test.mjs) |

## V19 · Studio integration 2026-12-22

[Profile validation, source preview, and on-demand research](05-tasks/05-V19.md) was merged at `fd43bbf` on top of `d1705d7`. Tests check selecting the correct RSS article, digest changes, blocking internal redirects, revisions, and replay. Studio has verified the real CLI with research, a blocked address, and a profile missing prerequisites.

**V19 check 2026-12-22.** The package studio-9ce13bd-fd43bbf-20261222T132535 on anhnq-sv pins fd43bbf. Studio reports that the voice configuration and permission to run AI are ready. A trial restore of the schema 1 history DB was done in an isolated area, and the checksum matched. When status by requestId returns not_found, Studio keeps the job waiting for reconciliation. Still to verify: switching real AI accounts and restoring media files, profiles, and the DB together.

The local npm test suite passed 203/204, skipping one Linux Chromium case. Running tests/v07-chromium-reader.test.mjs separately on a copy of fd43bbf at anhnq-sv passed 8/8, including the sandbox case that is skipped on macOS. Four 720×1280 Slide runs at 24 fps with VieNeu were measured; see Studio's S07 report.

## Documentation 2026-12-26

The docs were checked against the code at `eab50bb`. This round added [operations](../04-operations/00-README.md), the [`contentkit.yaml` reference](../01-setup/08-config-reference.md), and [`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs). On macOS, Node v25.9.0, `npm test` passed 207 cases and skipped 1, and `npm run test:pack` passed with an 845-file package. 2 code issues remain open:

- The render lock does not yet support Windows, so Windows can only generate content.
- `scripts/build-release.sh` accepts only wrapper `14696b4`. No newer wrapper version has been verified for release package 0.1.0.

## Trend analysis after merge

`V20`, `V21`, and `V22` were merged locally into `main` on 2026-12-26 at `ce323e1`, not yet pushed and not yet deployed to the target machine (branch `sdd/V22` at `0e3e25d`). The full test suite on macOS has 303 cases passed, 0 failed, 1 skipped (`V07 Linux Chromium`, runs only on Linux). The V20 to V22 sections below record the figures at the time each task was done.

## V20 · Trend signal collection 2026-12-26

[The `trends collect` command and 7 adapters](05-tasks/06-V20.md) were built on branch `sdd/V20` at commit `9344992`. On macOS, Node v25.9.0, `node --test` on `tests/trends-collect.test.mjs`, `tests/docs-reference.test.mjs`, `tests/v01-cli-contract.test.mjs`, `tests/v03-collect.test.mjs`, and `tests/v09-news-collectors.test.mjs` passed 37/37. The full `npm test` suite has not been run. All tests used fixtures, so it still needs to run against real sources and a YouTube API key. After the review fixes, `tests/trends-collect.test.mjs` passed 24/24.

## V21 · trend-research skill and trend analysis 2026-12-26

[The `trends analyze`, `show`, `list`, and `install-skill` commands](05-tasks/07-V21.md) were built on branch `sdd/V21` at commit `e1d07f4`. On macOS, Node v25.9.0, `tests/trends-analyze.test.mjs` passed 28/28 with a fake Gateway. After the review fixes at commit `ddcbfa4`, this test file passed 38/38. The second round of fixes at commit `f383ac7` keeps the reconciliation rules of `generate` unchanged. The full `npm test` suite has not been run. It has not been run with a real Gateway and provider, so it is not yet known whether `claude` and `codex` accept `output_schema`, or how long a research call takes.

## V22 · Trend-based ranking 2026-12-26

[`sortOrder: trend_score`, `--only-new` for news collectors, and `run --trend-topic`](05-tasks/08-V22.md) were built on branch `sdd/V22` at commit `d56e036`. On macOS, Node v25.9.0, `tests/trends-ranking.test.mjs` passed 21/21 with fake feeds and a fake Gateway. The full `npm test` suite has not been run. It has not been run with real feeds, with a report generated by a real agent, or with a real video render using `--trend-topic`.

## Fixes after the overall trend analysis review 2026-12-26

On branch `sdd/V22`: `trends analyze` re-queries a `research` call whose response was lost, according to `trends.recoveryPollSeconds`; returns `reconcile_pending` when the result is still unknown; adds `--research-workspace`; truncates overly long agent text; and skips corrupted report files. The content of the `trend-research` skill changed, so installed workspaces need `trends install-skill` run again. Verified with a fake Gateway; not yet run with a real Gateway and provider.

## Not yet verified against real systems

All tests on 2026-12-26 ran on macOS with fixtures and fakes of the other repo.

- Real sources have not been called: Google Trends, search suggestions, YouTube, Hacker News.
- `trends analyze` has not been run with a real Gateway and provider.
- The reduced `output_schema` has not been tried with real `claude` and `codex`.

## Open source preparation 2026-12-27

Added the set of open source policies (MIT `LICENSE`, `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `SECURITY.md`), the GitHub governance configuration (`.github/CODEOWNERS` assigning `* @anhnq15`, PR/Issue templates, and GitHub Actions CI running `npm test`), and license/repo metadata in `package.json` and `README.md`.

- **Branch protection on `main`:** cannot yet be enabled through the API while the repo is still `PRIVATE` on a GitHub Free account (GitHub returns HTTP 403 and requires switching to `PUBLIC` or upgrading to GitHub Pro). It will be applied as soon as the repo owner switches to `PUBLIC`.

On 2026-12-27, CI was split into two tiers: `test:fast` always runs, and `test:render` (`v05`, `v10`–`v16`) runs only when `src/`, `runtime/`, `templates/`, `tests/`, `fixtures/`, dependencies, or the workflow change. `npm test` still runs the full suite. The render tier now runs one job per file, and `v14` is split over three jobs, and the legacy golden frame tests in `v10`, `v11`, and `v14` are skipped when `CI` is set.

## Ubuntu VieNeu runtime · 2026-12-31

The `video-vi` project on `anhnq-sv` uses VieNeu `3.9.2` for `narration` and `ads-default`, both pinned to Phạm Tuyên. The same-voice test reduced peak RSS from 2.37 GiB to 0.90 GiB. The candidate produced a 48 kHz mono WAV with segment captions, and both live profiles passed the voice checks. A post-cutover WAV test used the production cache. The gateway check failed before and after the cutover, so the full gateway-to-render flow remains unverified. The previous runtime and config are available for [rollback](../04-operations/05-upgrade-vieneu.md#roll-back).

## Tour tiles in one column · 2026-12-31

A `html-tour-generated` run on `anhnq-sv` failed at render with `layout_violation` because the page prompt allowed rows and 2×2 grids while the renderer frames a single 1080 px column. The page prompts of `html-tour-generated` and `repo-tour` now ask for one vertical column, and the Tour page step reports `tile-outside-page` so the AI repairs the page before the voice and render steps. The fix has not been deployed to `anhnq-sv`.

## Frame caption below the page content · 2026-12-31

Frame AI pages may hold content down to y 1560, but the caption ended at y 1560 and covered the last card. Without Chibi the caption now starts at y 1576. `frame-ads-chibi` with Chibi now ends the caption at y 1815, like compare A/B; other layouts with Chibi are unchanged. Stills of real `frame-takram-organic` and `frame-ads-chibi` runs were checked; the caption has not been checked under the TikTok or Reels interface. Not deployed to `anhnq-sv`.

## DataForSEO signal adapter (V44) · 2027-01-01

`trends collect` has the paid adapter `dataforseo` (search volume, Google Trends change over 7, 30, and 90 days, top YouTube videos). It is off unless the adapter list names it. Verified only with a fake server on `127.0.0.1` (`tests/v44-dataforseo.test.mjs`); no request went to DataForSEO. Not deployed.

Pending for the operator (`V44-L`): create and fund the account, set `CONTENTKIT_DATAFORSEO_LOGIN` and `CONTENTKIT_DATAFORSEO_PASSWORD`, run one `trends collect`, and record here the number of calls and the cost. That run also has to confirm that the Google Trends and Google Ads endpoints accept location `2704` with `vi`. Reinstall the `trend-research` skill with `trends install-skill`, because `scoring.md` changed. The final review fixes send `+` and `%` encoded, drop trend changes between windows below 5 points, keep paid results when the spend ledger fails, limit the wait for its lock to 10 seconds, and stop after two transport errors; `V44-L` also has to confirm that search volume answers for `c++`. Optional and not done: the default `maxRequestsPerRun` of 12 drops six YouTube searches with 14 keywords. Content Studio still needs `dataforseo` in its own adapter list.

## V39 · Three pack styles and styles from the design library · 2027-01-01

[V39](05-tasks/25-V39.md) is built on branch `task/V39`. The kit now has `classic` and ten more styles: `swiss`, `poster`, `electric` and `organic` from Frame packs, and `night-coral`, `phosphor`, `copper-serif`, `plum-serif`, `mint-pop` and `signal-orange` from the design library. The owner chose proposals 1, 2, 4, 8, 9 and 10. Eight font packages were added. The import tool accepts 387 of 1,296 files, and all twelve proposals have the values of the specification.

Not measured yet:

| Measure | Pass | Result |
|---|---|---|
| Ten stored Tour pages drawn in each new style | at least 9 of 10 | not run; the pages come from `V38-R` |
| Ten real Tour pages in `night-coral`, the first dark style | as in `V38` | not run; needs approval and credit |

Until then the new styles can be chosen by hand for Tour, and Studio keeps them out of automatic selection there. The fixture page of the kit passes the audit in all nine new styles, with and without Chibi. Not deployed to `anhnq-sv`.
