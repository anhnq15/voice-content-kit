---
title: Voice Content Kit glossary
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/contracts/run.v1.schema.json
  - src/services/artifacts.mjs
  - src/services/template.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-26
---

# Voice Content Kit glossary

| Term | Meaning |
|---|---|
| `contentkit` | CLI that creates projects, selects templates, collects sources, generates content, renders video, and cleans up data. |
| Template pack | A directory with `template.yaml`, a prompt, an example plan, and optional assets. The kit keeps a snapshot of the pack in each run. |
| Run | One execution with an ID. `run.json` holds its status and output information. |
| Plan | JSON that describes the narration, the layout of each scene, and metadata. Each video type has its own schema: `slide-plan/v1`, `tour-plan/v1`, `frame-plan/v1`, or `ads-plan/v1`. |
| Snapshot | A copy of a source saved by `collect`, or a copy of the source and template inside a run. Its content does not change when the original page changes. |
| Checkpoint | A hash-checked intermediate file that `resume` can reuse. |
| `dispatch_unknown` | The kit has not been able to confirm the result of an AI submission. What happens next depends on the number of profiles and the saved state. |
| Artifact | An MP4 with its publishing metadata and a hashed manifest. The artifact ID is computed from 2 hashes. |
| Receipt | A JSON file issued by Publisher that confirms the status of each publishing target. `cleanup` checks this file before cleaning up. |
| Render lock | A lock shared by the kit and Studio so that each machine renders only 1 video at a time. |
| Export | An MP4 published in the output root. Measurements and the hash are recorded under `video` in the run manifest. |
| Evidence bundle | The `evidence.json` file written by `trends collect`, containing signals about topics currently getting attention. Each signal has a `ref`. |
| Trend report | A file following `trend-report.v1` written by `trends analyze`, ranking topics by content area with scores and evidence. |
| `topicKey` | A stable key for a topic across reports, made of the content area and a shortened name without diacritics. Pin and block use this key. |
| Research workspace | A workspace on the Gateway with `allow_research` enabled, containing only the `trend-research` skill and evidence bundles. |
