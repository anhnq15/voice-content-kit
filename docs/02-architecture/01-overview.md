---
title: Voice Content Kit overview
type: explanation
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/artifacts.mjs
  - runtime/render.mjs
  - src/services/source.mjs
  - src/services/history-store.mjs
  - src/services/host-lock.mjs
  - src/services/cleanup.mjs
last_verified: 2026-12-26
---

# Voice Content Kit overview

Voice Content Kit runs through a CLI or a Node API. The kit snapshots the source, reserves it for dedup, calls AI through the Gateway to generate a plan, and renders the plan into an MP4. Content Studio calls the same CLI and receives JSON results. A render from an existing plan skips the AI call.

```mermaid
flowchart LR
  Caller["CLI, Node API, or Studio"] --> Source["Collect sources"]
  Caller --> Generation["Pipeline generate"]
  Caller --> Video["Pipeline video"]
  Caller --> Cleanup["Clean up data"]
  Source --> Generation
  Generation --> History["SQLite history"]
  Generation --> Gateway["AI gateway"]
  Generation --> Video
  Video --> Lock["Render lock"]
  Video --> Media["VieNeu, Whisper, Remotion, FFmpeg"]
  Video --> Artifact["Run, checkpoint, and artifact"]
  Generation --> Artifact
  Cleanup --> Artifact
  Cleanup --> History
```

| Component | Role | Reference |
|---|---|---|
| CLI and Node API | Accept parameters, choose the config, and feed the request into the pipeline. | [CLI](../../src/app/cli.mjs) · [Node API](../../src/app/index.mjs) |
| Source collection | Reads files, URLs, RSS, and collectors, blocks internal addresses, then stores a snapshot. This step does not call AI. | [SourceService](../../src/services/source.mjs) |
| SQLite history | Reserves the source before calling AI so that 2 runs do not work on the same content. | [History store](../../src/services/history-store.mjs) |
| Pipeline generate | Loads the template, calls the Gateway, reconciles the submission, and saves the schema-validated plan. | [Pipeline generate](../../src/pipeline/generate.mjs) |
| Render lock | Ensures each machine renders only 1 video at a time. The lock supports only Linux and macOS. | [Host lock](../../src/services/host-lock.mjs) |
| Pipeline video | Generates the voice-over, measures timing, creates captions, renders with 1 of 4 renderers, and checks the MP4. | [Pipeline video](../../src/pipeline/video.mjs) · [Renderer](../../runtime/render.mjs) |
| Run and artifact | Keeps the source and template snapshots, state, checkpoints, and a hashed manifest. | [Artifact store](../../src/services/artifacts.mjs) |
| Data cleanup | Checks receipts, file ownership, and held pins before deleting. Dedup history is retained. | [Cleanup](../../src/services/cleanup.mjs) |

The Gateway holds the AI provider accounts and credentials. Studio holds posts, the render schedule, and the approval step. Publisher posts and issues receipts.

The path of each run is described in [data flow](03-data-flow.md).
