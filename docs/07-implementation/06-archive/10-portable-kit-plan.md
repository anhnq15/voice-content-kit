---
title: Implementation plan for a standalone installable content generator
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# Implementation plan for a standalone installable content generator

[Design, skeleton, configuration, and template contract](../../06-specs/03-portable-kit-design.md)

## Working directories

| Role | Path relative to the new repo root |
|---|---|
| Project to implement | `.` |
| Voice UI source and media baseline | `../create-video-from-md/my-ai-news-video` |
| Python gateway source | `../ai-cli-wrapper` |

When you open an agent from this repo, read `AGENTS.md` at the root to determine the task and scope. The source paths in this plan belong to the projects listed in the table above. If the two source projects are located elsewhere on the target machine, identify the corresponding checkouts again in the working session. Run-time configuration uses the kit's config file and the gateway URL.

## Handoff goal

On a clean machine, a user installs `voice-content-kit` and uses an `ai-cli-wrapper` installed on the same machine or already deployed elsewhere. They provide a URL, topic, text, or Markdown file together with a template they created. The CLI produces a script and metadata, or outputs an MP4 with the selected voice and captions. Changing the endpoint with the same protocol requires only a configuration edit. Using a gateway with a different protocol is done by switching to another declared profile.

Implement in a new `voice-content-kit` Git repo with its own lockfile, CI, change history, and release process. The `../create-video-from-md/my-ai-news-video` source repo provides the baseline and fixtures to verify each part. Each PR in the new repo ports one service boundary or one small execution path, verified against reference data before the next service is connected. The current production flow keeps running during implementation. The package name, CLI commands, and configuration in the two documents are proposals.

## Order and handoff conditions

| Milestone | Depends on | Scope | Exit condition |
|---|---|---|---|
| M0. Measure the baseline | Current checkout and wrapper | Fixtures, gateway contract, paths, timing, and export identifiers | Reference output, the `slide-plan/v1` schema, and measured real limits exist |
| M1. Generate content | M0 | Config, sources, templates, AI adapter, artifacts, and CLI | A self-made template runs through the wrapper, the URL can be changed by config, and the lost-response test passes without duplicate sends |
| M2. Render video | M1 | VieNeu, captions, Remotion, resume | A headless command produces an MP4 with the correct specs, with each run's timing and assets in a root outside the repo |
| M3. Install on a clean machine | M2 | Package, installer, documentation, smoke test | Install the two checksummed artifacts, run on the same machine and over a private network, and render a fixture offline after setup |
| M4. Migrate Voice UI and legacy modes | M2 for the spike, M3 for rollout | UI adapter, Frame, Tour, Ads, batch, and compatible export | The UI has parity and rollback. Enable export separately after proving safe repetition and preserving old schedules with fixtures |

### M0. Measure the baseline and check feasibility

[M0 baseline and reproduction commands](../07-milestones/01-m0-baseline.md)

1. Freeze a snapshot of the video checkout and wrapper as the baseline by commit or hash, with a list of in-progress changes. Record enough fixtures for text, one public URL, one Slide template, and one Frame template. Fixtures contain no credentials, personal data, or voices without distribution rights.
2. Record the list of artifacts and required fields for each mode. Capture the stage order, audio duration, subtitle cues, MP4 dimensions, caption/hashtag, style, and naming. Choose one Slide fixture to check by content and media specs. Use video hashes only within environments with the same renderer and font versions.
3. Measure the actual prompt after combining template and URL, including characters/bytes, JS output or returned HTML, time to first/last event, information on timeout, and parallelism. Use the demo gateway to check the client, then one real request on a separate wrapper workspace to check credentials, model, and limits. The wrapper defaults to 120 seconds, up to 1,800 seconds under the current config. The old pipeline can wait 3,600 seconds for a long stage. If fixtures need to exceed the wrapper's limit, split the stage, reduce examples to the budget, or add a capped server configuration with a test for the real case.
4. Inventory the runtime on the two planned machines, including Node, Python, FFmpeg/FFprobe, Chromium, Whisper.cpp, fonts, TTS models, and cache directories. Measure one VieNeu CPU segment for each of `model-default`, `preset`, and `reference`. If a full English voice is needed from the first version, run a spike with a suitable engine and check subtitle cues separately. Tie the results to model and engine versions.
5. Inventory the sources and distribution rights of Remotion, models, fonts, template assets, branding music/images, and model cache. State which parts are embedded in the package and which the operator installs on the machine. `ai-cli-wrapper` at the current path has a package and tarball, but the provided checkout has no Git metadata. Settle the wrapper's version control source before releasing a new dependent version.
6. Pin the `slide-plan/v1` schema and fixture, the scene → WAV → frame mapping rules, the frame counts of intro/outro/gaps, and the convention for export basename/legacy slug. Record a snapshot of `/scheduler/suggestions` with a fixture store, and define fixtures for the `/logs` and `PIPELINE_RESULT` responses for Studio preview and the MP4 return path. Use isolated data in the spike.

### M1. Split the core and protocol

[M1 acceptance results](../07-milestones/02-m1-core.md)

1. In the initialized `voice-content-kit` Git repo, add an ESM package, locked dependencies, `bin`, package exports, and a trial build with a `files` allowlist. Set up CI to run unit/contract tests and a smoke test from the tarball. Split the contracts from the entry point, assemble services in `src/app/`, and create a separate context for each run. Do not use `process.chdir()` to switch roots between two jobs in the same server.
2. Write schemas for config, template pack V1, request, event, and artifact. Fix precedence, path/symlink validation, and size limits. `doctor` checks write permission, file refs, templates, binaries, the browser, and gateway reachability. Use a separate config context for each test. `templates check` is read-only and reports errors down to the exact field/file.
3. Turn the source resolver into an independent step. Support text/topic/file and public http(s) URLs. Keep the reader's URL and redirect checks, and add tests for DNS, rate/size/time limits, and Firecrawl fallback. URLs leading to a repo, video, or login page go to the corresponding adapter when supported. In the local app, only open files from a granted root or files the user selects through the configured input mechanism.
4. Separate prompt assembly and output validation. Use a versioned schema, check fenced JSON, report specific field errors, and have a configured maximum number of repair rounds. Keep the full source snapshot on the video host. If the prompt must be shortened, report what was cut and use only validated sources. Write Markdown, plan, and metadata with atomic writes.
5. Implement two AI adapters behind the same interface. Prioritize wrapper JSON in the spike, then add SSE with chunk parsing, final event, timeout, abort, and HTTP errors carrying provider/run IDs. Test `429` and SSE `error: busy`, a wrong token, an oversized response, both transports, and a reverse-proxy prefix. For disconnects before `run.started`, after `run.started`, and after the provider finishes but before the result arrives, count provider calls. The acceptance result is that the attempt is kept, `resume` does not resend on `dispatch_unknown`, and a plan is committed only after the adapter's correct completion signal and a schema pass.
6. Wire up the `init`, `templates list/check`, `generate`, `status` CLI and the run manifest. Ensure `generate` works without TTS/Chromium installed. Add a self-made template fixture that goes from text to metadata, and from URL to the same artifact. The gate checks the CLI in a directory outside the repo and a config that uses paths with spaces or Vietnamese characters.

### M2. Voice, captions, headless render, and recovery

[M2 acceptance results](../07-milestones/03-m2-video.md)

1. Wrap the existing VieNeu batch runner. Accept a validated profile, generate JSONL, and read a WAV per segment. Split the existing timing measurement, concat, loudness, and cache out of the CLI file. Default model, preset, and audio ref are three separate paths. Test a nonexistent ref, a ref whose content changes but whose filename stays the same, an engine/language change, silent audio, and wrong timing metadata. Unsupported language errors surface at preflight.
2. Use `ffmpeg` and `ffprobe` resolved from config/PATH. Replace the shared `temp` creation with a per-run temporary directory. When word captions are enabled, install a versioned aligner model through a setup step and write the cache outside the run. For translated or segment-distributed captions, metadata marks the timing as approximate. Turning captions off must still keep voice timing for the renderer.
3. Split the Slide composition into a packaged entry point. Use final props and a per-run asset catalog. Test missing timing, required cues, assets, and unsupported sizes. Check cue and timeline accuracy at the M0 marks with a fixture that has an intro, outro, and gaps. Render two runs with same-named assets of different content. Use a bundle and cache keyed by renderer/template version.
4. Implement the stage runner for `generate`, `run`, `render`, `resume`. Two processes resuming the same ID have only one owner. Commit checkpoints after validation and keep the run's snapshot on resume. The same valid plan does not call AI again. A rerun that changes the ref reruns only voice, captions, and render. A style change reruns only render when narration/timing match. Separately test `dispatch_unknown` and confirmed reruns, including an adapter that cannot return a request ID.
5. Verify two processes sharing a cache key, two exporters competing for the same destination, and a stop while writing the cache or MP4. Cross-process locks, reclaiming dead owners, staging, and atomic commit must ensure there are no partial files and no artifacts mixed between runs. AI/TTS/render limits are independent, respect the wrapper's capacity, and check shutdown/cancel.

Confirm each leg of the path in the new repo in turn. Run `SourceService` and `TemplateService` with data fixtures, then have `GenerationService` create a plan through the wrapper. Run `VoiceService` directly from a committed plan to check the WAV. Use that WAV to check `CaptionService`, then use the saved plan/WAV/cues to render with Remotion. Only after each service passes, run the same end-to-end case from URL to MP4. The baseline and reproduction commands go with each PR so the specific change can be reviewed.

### M3. Package and document setup on a new machine

[Setup guide](../../01-setup/05-install-release.md) · [M3 acceptance results](../07-milestones/04-m3-release.md)

1. Create the Node tarball with `npm pack` from the built package. Inventory the Python helpers, sample templates, schemas, renderer entry points, fonts, and runtime assets. Playwright, the Whisper wrapper, and fonts used at run time must be in the package or installer according to capability, even if they are currently in `devDependencies`. Verify with a read-only package directory, a new prefix and cache, outside a checkout, and without manifests generated on the old machine.
2. Use the existing Python kit through `kit.sh build`. Fix the verified wrapper distribution and lockfile. Add a wheel recipe if a deployment needs pip or an internal registry. The separate wrapper has its own provider CLI, auth, and workspace on the gateway host. The video host installs its own media venv for VieNeu, FFmpeg/FFprobe, and Chromium. Whisper and models are optional setup by profile.
3. Pin install versions/sources per capability: `generate`, TTS, captions, and render. Install from exactly two checksummed artifacts on macOS Apple Silicon and Linux x86_64 CPU if support for both is announced. Windows through WSL2 is verified separately. Run `generate` before installing media. After setup, turn off the network and render a local fixture. Record the commands, `doctor` log, and MP4 specs for each machine.
4. Write and run recipes for both packages on the same machine, and for a gateway on another machine through a TLS proxy or tunnel. Test changing to a base URL with a prefix, authentication with the configured workspace/model, and requests from a video host without a provider CLI. Cover JSON/SSE slot exhaustion and client/proxy/provider timeouts. The gateway host has no permission to read the video host's local source files. Check that tokens stay only on the server or CLI.

### M4. Migrate Voice UI and running workflows

[Adapter, fixtures, and M4 acceptance status](../07-milestones/05-m4-legacy-integration.md)

1. Enable the `/pipeline` adapter for a trial workspace. Pin the engine when a job is accepted, so that turning the flag off changes the path only for new jobs. Replay A–Z, manual, batch, and `/stop` through fixtures. Check `/logs`, `PIPELINE_RESULT`, reconnect, per-stage errors, two concurrent jobs, results returned to Studio, and the Slide MP4 download/view path. Enable by default only once there is parity and rollback is verified while jobs are in flight.
2. Frame migrates through a manifest adapter, keeping the `assetTemplate` dependency, layout/readability, audio mix, and outro rules. Package or explicitly allow the declared JS/assets, and run offline with one regular Frame and one template with its own rules. Compare images at transition marks, measure audio/cues, check staging cleanup on cancel, and export only after the media is valid. Tour keeps the HTML/camera and bbox pipeline. Ads keeps the voice profile and composition. Mixed/stickman/algo keep their own schemas. Manim and specialized batch keep the old entry points until fixture parity passes.
3. First support reading old content directories and the `vi`/`en` variants in read-only mode. If data must be moved, the migration tool has `--dry-run`, writes to a new root, compares the artifact/slug/metadata mapping, and opens old plans through a compatibility adapter. Every patch-release migration has a record, a rollback option, and a backup of shared output.
4. Keep the current checkout, port, store, and Orca 17:30 flow during rollout. Verify the exporter with fake stores/publishers for TikTok, Instagram, Threads, and YouTube. Mandatory cases include two videos with the same slug on different days, `vi`/`en` versions, exporting the same artifact twice, two parallel exporters, a process dying between writing metadata and commit, and `scheduled`/`uncertain` schedules. Before/after suggestion snapshots must keep already processed videos out of suggestions, check the correct `title*.md`, leave mtime unchanged on repeated export, and keep the payload at `postNow: false`. Turn off the UI rollout or export, then verify the old schedule reads back. Enable real export only after separate acceptance for the workspace chosen to use it.

## Proposed acceptance flow

Example target commands for the packaged build, run from the user's data directory.

```bash
shasum -a 256 -c SHA256SUMS
mkdir ./contentkit-install
tar -xzf voice-content-kit-0.1.0.tgz --strip-components=1 -C ./contentkit-install
bash ./contentkit-install/runtime/install.sh
export PATH="$PWD/contentkit-install/bin:$PATH"
contentkit init --dir ./my-content
contentkit doctor --config ./my-content/contentkit.yaml
contentkit templates check --path ./my-content/templates/editorial-vertical
contentkit generate --config ./my-content/contentkit.yaml --template editorial-vertical --topic 'Giới thiệu Git worktree'
contentkit run --config ./my-content/contentkit.yaml --template editorial-vertical --url https://example.org/article --language vi
contentkit run --config ./my-content/contentkit.yaml --template-path ./my-content/templates/editorial-vertical --file ./my-content/inputs/brief.md --voice-ref ./my-content/voices/vi.wav --language vi
contentkit resume --config ./my-content/contentkit.yaml --run-id RUN_ID
```

The URL in the example is a placeholder. Acceptance uses a public URL chosen by the team as a fixture, with a stable source, or an HTTP fixture server for CI. Real content uses the workspace, token, and limits configured on the wrapper. The smoke test covers both a sample template and a hand-written one, with no need to open the UI when running the CLI.

| Group | Evidence to keep |
|---|---|
| Fresh install | Install log from tarball/kit, `doctor` pass, run output in an empty directory outside the repo, same version on both machines |
| Input/template | URL with provenance, text/topic/file handled correctly, a hand-written template runs with config only, a wrong template is blocked before AI |
| Gateway | Two base URLs with the same protocol, switching to the old gateway by config, remote has no shared filesystem, 401/403/422/429, timeout and SSE missing its final event are classified correctly |
| Voice/captions | Vietnamese WAV and MP4 with a preset and a custom ref, cues match the measured timing, unsupported language fails at preflight, captions off/word/segment output correctly |
| Render | MP4 with two verified tracks, paths with spaces, stable assets/fonts, batch needs no UI or Edge and concurrent renders do not mix data |
| Recovery | Kill mid-stage then resume, a TTS error keeps the valid plan, no token leaks into logs, retry does not duplicate artifacts, re-export does not create duplicate publishing suggestions |
| Integration | Legacy Voice UI and batch through the rollout flag, Slide/Frame/Tour/Ads fixtures pass, confirmed schedules of the current workspace remain readable |

## Checks done during the investigation

- Read the path from `POST /pipeline` through `gen-pipeline.mjs`, the voice/caption stages, and the two render paths. Checked the structure of the tarball kit in the wrapper and ran the wrapper's 11 existing tests. All passed, with one Starlette TestClient deprecation warning.
- The implementation results after the investigation are in [M0](../07-milestones/01-m0-baseline.md), [M1](../07-milestones/02-m1-core.md), [M2](../07-milestones/03-m2-video.md), and [M3](../07-milestones/04-m3-release.md).
- The first milestone assumes internal distribution, a V1 sample template using a registered layout, and Vietnamese as the first verified configuration. If users need to load their own HTML/JS, or English is needed on the same release day, add these two capabilities to the M0 spike to quantify them before locking the M1–M2 scope.

## Review finding tracking

| Review | Milestone gate |
|---|---|
| F01 · P0 | M1 proves `dispatch_unknown` does not call again on its own; M2 checks that `resume` keeps the same policy |
| F02 · P0 | M4 proves repeat-safe MP4 handoff with matching metadata before export is enabled |
| F03 · P0 | M2 settles per-run timing and assets; M3 proves it from the tarball on a clean machine |
| F04 · P1 | M0 measures the workload, M1 checks adapter errors, M3 checks the two-machine transport |
| F05 · P1 | M3 confirms dependencies and smoke from exactly two distributed artifacts |
| F06 · P1 | M0/M1 lock the schema, IDs, template snapshot, and paths; M4 keeps Frame dependencies |
| F07 · P1 | M2 confirms the three voice profile types and cues after processing the final WAV |
| F08 · P1 | M4 checks offline Frame, media parity, cancel, and staging |
| F09 · P1 | M2 checks cross-process locks and cache; M4 checks the export lock in the scheduler |

M0 can start with fixtures. The items above are implementation acceptance conditions. [Independent review](../../08-reviews/01-2026-12-03-portable-kit-design.md)
