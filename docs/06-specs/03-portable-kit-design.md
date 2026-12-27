---
title: Design for splitting Voice UI into a standalone installable content generator
type: reference
audience: [dev]
sources:
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/template.mjs
last_verified: 2026-12-14
---

# Design for splitting Voice UI into a standalone installable content generator

## Proposed architecture

Create a standalone Git repo `voice-content-kit` next to `create-video-from-md` and `ai-cli-wrapper`. The new repo provides a Node.js package, the `contentkit` CLI, an internal API for the UI, and the whole pipeline from source to MP4. `ai-cli-wrapper` is an existing Python package that runs the AI CLIs on the machine hosting the gateway. The two packages are distributed separately and communicate over HTTP. Users can install both on the same machine or point the Node.js package at a gateway on another machine. Voice-over, captions, Remotion, and the media tools run on the machine where `voice-content-kit` is installed.

```mermaid
flowchart LR
    U[CLI or Voice UI] --> P[voice-content-kit pipeline]
    S[URL, topic, text, or file] --> P
    T[User's template pack] --> P
    P -->|Prompt and source data over HTTP| A[ai-cli-wrapper or compatible gateway]
    A -->|AI text| P
    P --> V[VieNeu or configured TTS]
    P --> R[Remotion or Frame renderer]
    P --> O[Script, metadata, captions, and MP4]
```

The CLI and Voice UI call the same `runContent()` function. The UI can select the source, template, language, and voice, and view progress. The CLI flow works when the UI, Edge, and the publishing scheduler are all off. You can run `generate` to produce content, `render` to export video from an existing plan, or `run` to go from source to MP4.

## Comparison with the current code

| Area | Current code | Packaging consequence |
|---|---|---|
| Input | `POST /pipeline` in `voice-ui.mjs` saves `input.txt` and calls `gen-pipeline.mjs`. `src/voice/content-source.mjs` has a URL reader, public URL checks, optional Firecrawl, and an HTML/RSS fallback. | Reuse the reader but move source selection, limits, and normalized results out of the HTTP route. |
| AI calls | `src/voice/call-ai.mjs` takes a CLI command string, parses it, then sends `/v1/chat/completions`, passing model and context through `X-Project`. Some commands fall back to a local CLI. | Needs a typed AI call contract and an adapter per protocol. The local CLI serves current compatibility. |
| Prompts and templates | Slide reads prompts under `prompts/`. Frame reads `templates/frame/<id>/template.json`, HTML samples, and assets. Tour generates HTML or takes HTML through a separate path. | Standardize the manifest and separate prompt, examples, and renderer. Provide a converter for existing Frame templates. |
| Voice | `voice-config.mjs` defaults to VieNeu, with Python pointing into a personal directory. `gen-voice.mjs` uses a preset or reference audio, with concat, normalization, and caching. `scripts/vieneu-infer-batch.py` takes JSONL and outputs WAV. | Keep the existing voice processing in the adapter, pass the resolved configuration into each job, and provide a separate Python environment on the target machine. |
| Captions | `sub.mjs` uses Whisper.cpp for Vietnamese. The legacy English audio flow creates approximate Vietnamese captions based on segment marks. | Separate content language, voice-over, and captions. State clearly whether captions are per word or approximate per segment. |
| Render | Slide, Tour, and Ads register compositions from a shared manifest in `src/Root.tsx`. `gen-pipeline.mjs` syncs the manifest to open Studio for those modes. Frame uses `render-frame.mjs`, Playwright, and FFmpeg to export MP4. | Add a headless MP4 export command for Remotion from each run's props. Frame is a different renderer behind the same interface. |
| Data | Content under `public/contents/`, video under `out/`, cache and some manifests depend on `cwd`. The scheduler uses the current MP4 list and metadata. | Separate the data area from the installed package. If the scheduler is reintegrated, export MP4 and sidecars through a compatible adapter. |

## Standalone repo skeleton

```text
voice-content-kit/                # new repo, sibling of the two projects in use
  package.json                    # bin, exports, and allowlist for npm pack
  src/
    app/                          # service wiring, CLI, local HTTP/UI
    contracts/                    # shared schemas, artifacts, errors, and events
    config/                       # precedence, path resolution, diagnostics
    pipeline/                     # orchestration, checkpoint, resume
    services/
      source/                     # text, topic, file, public URL
      template/                   # manifest, registry, template validation
      generation/                 # prompt assembly, AI calls, plan validation
      voice/                      # TTS, per-segment WAV, concat, and timing
      captions/                   # Whisper, per-segment captions, disabled
      render/                     # headless Remotion, Frame after migration
      artifacts/                  # run store, artifact checks and export
    adapters/                     # AI transports, subprocess, media, and legacy export
  runtime/                        # VieNeu helper, Remotion entry point, and compositions
  templates/                      # sample templates cleared for distribution
  tests/                          # tests by service, contract, e2e, and tarball install
  fixtures/                       # sources, gateway responses, audio, and test plans
ai-cli-wrapper/
  src/ai_cli_wrapper/             # keep the current service, CLI, runner, and kit
  tests/                          # add contracts for long workloads if the spike requires it
```

The `runtime/` directory holds code and assets that ship with the package version. The project packages itself without needing a `create-video-from-md` checkout, including when it runs voice generation and rendering. Setup on the target machine provides Python, VieNeu/model, Chromium, and FFmpeg at the accepted versions. The voice profile, model path, and cache directory can be replaced through config.

## Service module boundaries

The design is a modular monolith. Services run in the same Node.js application and can be called and tested separately. The AI Gateway is an HTTP boundary. VieNeu, Whisper, and the render tools are called through subprocess adapters or library APIs depending on the engine. The CLI and UI share a composition root to wire the services, so each machine configures dependencies only once.

| Service | Takes | Returns | Independent verification |
|---|---|---|---|
| `SourceService` | Source specification and allowed roots | `SourceSnapshot` with provenance | URL fixture, text, file, and redirect |
| `TemplateService` | Template ID or directory | Validated `ResolvedTemplate` | Manifest, renderer capability, and asset path |
| `GenerationService` | Source, template, and AI profile | `ContentPlan`, script, metadata | Fake gateway first, real contract later |
| `VoiceService` | Narration segments and voice profile | WAV, measured timing | Fixture plan through VieNeu with preset and ref |
| `CaptionService` | Audio, timing, and caption profile | Cues with language and timing accuracy | Compare cues with the WAV fixture |
| `RenderService` | Plan, audio, cues, renderer profile | MP4 and verified parameters | Render from a local fixture, confirm with `ffprobe` |
| `ArtifactService` | Run ID, results, and stage status | Manifest, checkpoint, export copy | Atomic writes, resume, and two concurrent runs |

`pipeline` owns stage order, cancellation, retry, and resume. Each service handles one job and receives configuration and adapters as parameters. Services exchange data through shared contracts and can be called with fixture inputs without running earlier stages. Only `app/` chooses implementations based on machine configuration. Host-installed dependencies and runtime resources must be described, version-pinned, and checked by `doctor`.

## Configuration and paths

Target configuration example on the destination machine. The command and key names below are the proposed contract.

```yaml
schemaVersion: 1
paths:
  inputDirs: [./inputs]
  assetDirs: [./assets]
  runsDir: ./data/runs
  outputDir: ./exports
  cacheDir: ./data/cache
  templateDirs: [./templates, /srv/content/shared-templates]
tools:
  ffmpegBin: /usr/bin/ffmpeg
  ffprobeBin: /usr/bin/ffprobe
ai:
  active: wrapper
  profiles:
    wrapper:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      tokenEnv: CONTENT_AI_TOKEN
      workspaceId: content-generation
      provider: codex
      timeoutSeconds: 300
    existing:
      transport: chat-completions
      baseUrl: http://127.0.0.1:8889
      tokenEnv: LEGACY_AI_GATEWAY_KEY
      model: codex
      projectRef: content-generation
tts:
  defaultProfileByLanguage: { vi: vi-reference }
  profiles:
    vi-reference:
      engine: vieneu
      language: vi
      pythonBin: ./.venv-media/bin/python
      model: pnnbao-ump/VieNeu-TTS-v3-Turbo
      backend: onnx
      device: cpu
      precision: int8
      voice: { kind: reference, audioPath: ./voices/vi.wav }
captions: { mode: word, language: vi }
```

- Package defaults → template → project configuration → per-run options. Env supplies tokens and specifically named infrastructure overrides. Effective values are written to the manifest after secret keys are removed.
- Paths in config are relative to the directory containing the config. Paths in a template are relative to the template pack. Paths in CLI arguments are relative to the directory the command is called from. Operator-configured absolute paths are supported. The UI/API uses only configured IDs and roots.
- Keep the URL suffix when the gateway sits behind a reverse proxy, normalize `/`, append the endpoint exactly once, and report a clear error if the URL, transport, or credential is wrong. You can change `baseUrl` within the same protocol, or change `ai.active` when the protocol differs. Article URLs and gateway URLs are configured separately.
- `tts.voice` accepts `model-default`, `preset` with `name`, or `reference` with `audioPath`. The first two branches work on a machine without a reference file. VieNeu enrolls one reference audio per batch and does not accept `textPath` in the V1 adapter. Other engines accept a transcript only if the engine's contract declares support. A per-run reference audio overrides the profile. Do not put the reference file in the tarball or send it to the gateway.
- The content `language`, `narration.language`, and `captions.language` are independent choices. The first package confirms Vietnamese with VieNeu. English opens up once a profile has been tested, possibly with a different engine. `word` is enabled only when a suitable aligner exists. `segment` outputs measured per-segment timing, including for translated captions. Unsupported combinations must fail before the AI is called.

## User-provided templates

```text
templates/editorial-vertical/
  template.yaml
  prompts/script.md
  examples/expected-plan.json
  assets/brand-mark.png
```

```yaml
schemaVersion: 1
id: editorial-vertical
version: 1.0.0
inputs: [topic, text, file, url]
languages: [vi]
outputs: [script, metadata, video]
prompt: prompts/script.md
examples: [examples/expected-plan.json]
outputSchema: slide-plan/v1
renderer: { kind: remotion, composition: editorial-slides, width: 1080, height: 1920, fps: 30 }
assetsDir: assets
```

`contentkit templates check --path ./templates/editorial-vertical` validates the manifest, example content, assets, and registered renderer. The CLI can use `--template <id>` from the configured directories or `--template-path <dir>` to run a template passed in directly. The prompt holds content guidelines, output structure, and goals. Examples shape writing style and form, while the run's source provides the facts. A different content template can use `content/v1` to output script, title, description, and hashtags without TTS or rendering. The first set of templates allows replacing prompt, examples, colors, typography, supported layouts, and assets. Frame HTML templates and renderer plugins with executable code are separate integration steps. Template assets must be inside the pack after symlinks are resolved. UI mode limits templates to the configured roots. Source URLs and AI output are treated as data and are not used to decide shell commands or file write paths.

`slide-plan/v1` has `schemaVersion`, language, metadata, and an ordered scene list. Each scene has a stable ID, narration, layout data following the renderer's union, and `assetId` values taken from a validated catalog. Finalize the machine-readable schema and valid fixtures in M0. When resolving a pack, reject duplicate `id@version` across roots and record copies of the resolved manifest, prompt, examples, fonts, and assets with their hashes. Resume uses that exact snapshot. An edited pack is picked up by a new run. For Frame, the adapter resolves `assetTemplate` into a declared dependency and snapshots the resources under the same rules.

## Contract between the two packages

`generate({ prompt, profile, signal, onDelta }) → { text, requestId }` is the transport boundary. The builder assembles the prompt, schema, source data, and examples into a size-measured payload. The AI returns content to the schema validator on the Node.js side. The gateway only needs to receive text over the network, even when the source is a local file on the video machine.

| Transport | Sends | Receives |
|---|---|---|
| `ai-cli-wrapper` | `POST /v1/runs` with `workspace_id`, `provider`, `prompt`, `stream`, optional `agent`. Bearer token scoped to workspace/provider. | JSON `{run_id,provider,text}` or SSE `run.started`, `text.delta`, `run.completed`, `error`. Write the result only once it is complete, after the terminal event. The model is configured at the provider on the wrapper side. |
| `chat-completions` | `POST /v1/chat/completions` with `model`, `messages`, and the old gateway's compatibility header. | Completion content and stream events per the old gateway adapter. Keep the stream termination behavior specific to it in this adapter. |

The wrapper currently limits the prompt to 12,000 characters, stdout to a 2,000,000-byte threshold, default timeout to 120 seconds (configurable up to 1,800 seconds), and default parallelism to 2. Measure each template with real fixtures before finalizing the package. If a limit is exceeded, prefer splitting stages or trimming the parts that may be trimmed under a transparent budget. The wrapper binds to loopback. For a gateway on another machine, use a reverse proxy with TLS and authentication or a tunnel in a private network, keep the path prefix, and turn off buffering/POST retry at the proxy. Set clear connect timeout, stream idle timeout, and total deadline at the client, proxy, and provider. `doctor` and `/health` verify local conditions. Only an authenticated request from the video machine verifies provider/workspace permissions and the actual network path. Tokens stay on the CLI/server side only.

Lost AI responses. The pipeline records the attempt before sending. JSON provides `run_id` only when there is a result. SSE provides the ID through `run.started`, and the plan may be committed only after `run.completed` and a schema pass. JSON `429` and SSE `error: busy` are the cases where the wrapper reports that the provider was not run. When the connection drops and it cannot yet be proven that the request never reached the gateway, including before `run.started`, record `dispatch_unknown`, keep the ID if there is one, and block `resume` from resending on its own. The wrapper has no result lookup or idempotency yet. The user confirms a resend through an explicit option, and the new send gets its own attempt. Automatic reconnection needs both status lookup and idempotency in the wrapper. Legacy keeps the adapter's own rules for receiving results.

For jobs from Studio, `--ai-account-policy` can carry `provider`, `workspaceId`, an optional `model`, and an optional `strategy`/`accountIds` pair. Voice Kit takes the connection from the active Wrapper profile and writes a snapshot of the selected configuration into the run. The per-job choice is converted to `workspace_id`, `provider`, `model`, and the account policy in the Gateway API. Jobs that use the YAML configuration and the old policy by `profileId` remain supported.

The account list contract accepts `targets` with `accountId`, `provider`, and model. When Studio has selected an account by the rotation cursor, Voice Kit pins that target as the default mode. With a priority list, each target creates its own candidate, even when providers are the same. Replay matches by candidate and Gateway attempt to avoid resending while the status is undetermined.

## Stages, runs, and artifacts

1. Resolve source. `topic` is a topic supplied by the user, `text` is user-entered content, `file` reads `.txt`/`.md`, `url` takes content from a public article. Store the normalized source and provenance including final URL, source title, fetch time, and hash. A topic without a URL automatically generates only from the supplied data. Additional lookup is a separate source adapter capability.
2. Generate and validate. Select template/version, build the prompt, call the AI, validate the plan against the schema, and save `plan.json`, `script.md`, and `metadata.json`. Keep the title, description, and hashtag mapping so `title*.md` can be exported in the old format.
3. Narrate and caption. Assemble and process the WAV, then measure timing from the final WAV after concat and tempo change. `timing.json` maps scene IDs to time ranges on the final track. Caption cues must be ordered and fall within the final WAV. The cache covers engine/model version, ref hash, narration, and voice parameters. Changing the voice invalidates voice/caption/render. `disabled` mode keeps timing without needing Whisper.
4. Render and export. Headless Remotion has a stable entry point and composition ID and takes the validated plan, `timing.json`, WAV, cues when captions are on, and a per-run asset catalog. The template manifest sets `width`, `height`, and `fps` within the range the renderer declares. Unsupported values, missing timing, or missing required assets fail the final render. Compute the frame count before rendering from measured timing and the intro, outro, and pause policy; package the entry point independently of Studio's generated manifest. Two runs using assets with the same name have separate paths. The M2 gate measures timeline and track deviation with `ffprobe`, with a target of at most one frame after accounting for encoder padding.

Each run has its own `runs/<runId>/run.json`, source/plan, audio/captions, temporary render, and log. `ArtifactService` owns atomic commit, per-run cross-process locking, and locks by cache key and export destination. Write a temporary file, check the content, then publish it into the same filesystem. The lease records the process identity and a way to tell whether the owner is still alive. Reclaim it only after verifying the owner is dead, then check or clean up staging; lock age is not enough to reclaim it. `resume` uses the recorded source/template snapshot and continues from a valid checkpoint under the AI policy above. A deliberate rerun can change source, style, or voice. Reuse only checkpoints whose input hashes match.

## MP4 handoff to the scheduler in M4

Use a stable artifact identifier from the validated manifest, including the MP4 hash and metadata. Export stores a reservation by destination workspace and artifact, and keeps the same basename, legacy slug, and mtime on reruns. Issue a separate basename and lookup slug per render, compatible with the old loader's type and language suffix conventions. Reject conflicts with other files or metadata, including when the destination file has a job pending or awaiting verification. Within the same destination lock, check `title*.md` with the legacy lookup against the exact expected MP4 mtime. Write metadata first, then rename the MP4 from staging on the same filesystem into `out/`. If the process dies after the rename and before the commit, the next run compares the hash with the reservation and records the existing file, keeping its mtime. Enable only manually per workspace, after testing with a separate store and publisher.

## Scope of the first release

- The first milestone supports creating script/metadata or vertical MP4 from the CLI with a Slide template, with `vi`, VieNeu CPU, preset/ref, and optional captions. Users try it on URLs, text, and their own templates.
- The current Voice UI gradually moves to calling the core. Then migrate the Frame, Tour, and Ads templates and the specialized render branches. Keep the existing routes, data formats, and scheduler working during the transition. Publishing is an optional integration on the workspace in use, with an explicit artifact handoff.
- `ai-cli-wrapper` already has `pyproject.toml`, `uv.lock`, and a kit tarball. The video package is currently `private: true`, `UNLICENSED`, and has no packaged CLI. The internal distribution carries only inventoried runtime, templates, and assets. Voice reference files, credentials, downloaded models, MP4s, and personal data stay on the operating host.

The implementation, testing, and acceptance milestone plan is in [portable-content-kit-plan.md](../07-implementation/06-archive/10-portable-kit-plan.md).
