---
title: Render data and file cleanup on Ubuntu
type: reference
audience: [dev]
sources:
  - src/services/cleanup.mjs
  - src/services/artifact-pin.mjs
last_verified: 2026-12-26
---

# Render data and file cleanup on Ubuntu

This note connects the requirement to save SSD space on `anhnq-sv` with the dedup and cleanup design of Content Studio. Verify one clip with picture, voice, and captions on the target machine before you turn on the render schedule. [Set up Voice Kit on Ubuntu](../01-setup/06-ubuntu-server.md)

## Existing data

The media store writes checkpoints per run and complete exported videos under the export root. After one render there may be two copies of the MP4, one in `data/runs/<runId>/media/render-*/` and one in `exports/`. WAV files may be in `data/cache/voice/` and in the run's checkpoint. `cleanup` removes these copies after checking the receipt, `discard-video` deletes a version that was not handed off, and `cleanup-orphans` cleans up abandoned runs and old WAV cache. The kit does not run these commands on a schedule by itself. [Usage](../04-operations/03-cleanup-backup.md) · [Cleanup](../../src/services/cleanup.mjs)

## Retention and cleanup policy

| Data | How it is kept and cleaned up |
|---|---|
| MP4, sidecar, and checkpoint | Keep while awaiting approval, awaiting upload, or with any `uncertain` target. Consider deletion only after Publisher has confirmed all targets or received a durable copy. |
| Input | Input that the pipeline created for a run is considered for cleanup once nothing references it. Keep user source files and shared input. |
| WAV cache and orphan runs | Consider WAV cache after 14 days and orphan runs after 7 days, when no lock, pin, claim, or job references them. |
| Dependencies and credentials | Keep `install/`, `tools/`, `cache/huggingface/`, `gateway/`, templates, config, and reference voices outside the cleanup area. |

Studio records `cleanup_pending` from the receipt before it calls cleanup. The cleanup command follows a journal, can be rerun after an interruption, and keeps a `cleaned` record. Test the operation with dry-run and fixtures after a restart before you turn on a timer or automatic deletion. The proposed disk warning threshold is under 20 GB free. Keep additional headroom according to the measured size of temporary files on the target machine.

In **Video & duyệt** (Video & approval), the operator can confirm deletion of a video that has not been handed off. Voice Kit compares the artifact's ID and two hashes, holds the preview lock, then cleans up the export and media checkpoint following the journal. The content generation schedule and the publishing schedule lead to the cleanup suggestion of each render attempt. When a video has been handed off, Studio cleans up only after checking receipts for all known handoffs of the artifact. Render attempt history and dedup history are still kept.

## Delete a draft in the Trash

Studio checks that the post is in the Trash and no attempt is still using it before calling Voice Kit. `purge-content --run-id ID --plan-sha256 HASH --dry-run --json` checks the hash of the plan the user has seen. The confirming command uses the same ID and hash, saves a journal, then cleans up the run's own snapshot, plan, and media. Rerun after an interruption with the same ID and hash. The command keeps user source files, shared assets, and dedup records. A run that has ever had a render state or an artifact continues to use the video cleanup process based on the owner's evidence. [V17 scope and acceptance cases](../07-implementation/05-tasks/03-V17.md)

## Dedup

SQLite keeps `sourceKey`, mode, language, run, artifact, and status. Voice Kit makes a reservation before it calls the AI. A retry continues the old run while a checkpoint remains; duplicates across modes depend on the schedule configuration. The dedup history is still used after media is cleaned up. [Voice Kit specification](01-voice-kit-v1.md) · [Legacy handoff with fixtures](../07-implementation/07-milestones/05-m4-legacy-integration.md)
