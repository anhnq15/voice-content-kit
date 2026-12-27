---
title: Diagnose Voice Content Kit
type: explanation
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/doctor.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
last_verified: 2026-12-26
---

# Diagnose Voice Content Kit

```mermaid
flowchart TD
  Symptom["CLI error or no MP4 yet"] --> Local["Config, template, or media"]
  Symptom --> Source["URL or file source"]
  Symptom --> Run["Gateway or run state"]
  Symptom --> Lock["Render lock"]
  Symptom --> Clean["Data cleanup"]
```

| Group | First check |
|---|---|
| Config/template/media | Run `contentkit doctor --config ./contentkit.yaml`. The result splits checks into required ones and capability-dependent ones. In a source checkout, replace `contentkit` with `node src/app/cli.mjs`. |
| Source | Check the number of source flags, the file extension, the input root, or the public URL. [Look up the message](01-error-codes.md) |
| Gateway/run | Use `contentkit status --config ./contentkit.yaml --run-id RUN_ID`. Review the state, attempt, and stored error code before deciding to resubmit. |
| Render lock | For `lock_busy`, wait for the other render to finish. For `lock_recovery_blocked`, check `error.details.reason`. On Windows, this error always occurs when rendering video. [Look up lock codes](01-error-codes.md#render-lock) |
| Data cleanup | Rerun with `--dry-run --json` and read `error.code`. [Look up cleanup codes](01-error-codes.md#data-cleanup) |
