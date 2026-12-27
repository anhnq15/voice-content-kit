---
title: Clean up data and back up
type: how-to
audience: [ops]
sources:
  - src/app/cli.mjs
  - src/services/cleanup.mjs
  - src/services/history-store.mjs
  - src/services/studio-profiles.mjs
  - src/config/index.mjs
last_verified: 2026-12-26
---

# Clean up data and back up

The kit does not clean up on a schedule by itself. The operator or Studio runs the commands below. The [cleanup policy](../06-specs/02-cleanup-policy.md) records which kinds of data are kept.

## Choose a cleanup command

| Situation | Command |
|---|---|
| The video has been handed off and has a receipt | `cleanup` |
| Failed or abandoned runs and old WAV cache | `cleanup-orphans` |
| A video that has not been handed off and does not need to be kept | `discard-video` |
| A draft that was never rendered | `purge-content` |

## Clean up handed-off video

A receipt is a JSON file that Publisher issues to confirm each publishing target. The file must be in `paths.receiptsDir`, which defaults to `data/receipts`.

1. Preview. This command does not delete files.

   ```sh
   contentkit cleanup --config ./contentkit.yaml --run-id RUN_ID \
     --receipt ./data/receipts/RECEIPT.json --dry-run --json
   ```

2. Check the file list, then run the command again without `--dry-run`.

If the command is interrupted midway, run it again with the same receipt. The kit reads the cleanup journal and continues. The dedup history is kept after cleanup.

## Clean up abandoned runs and cache

```sh
contentkit cleanup-orphans --config ./contentkit.yaml --dry-run --json
contentkit cleanup-orphans --config ./contentkit.yaml --json
```

In the result, `toDelete` is what will be deleted, and `kept` is what is retained, with reasons. `triage` is what needs a human to look at it, such as a run still in `dispatch_unknown` or a video without a receipt. The default retention is 7 days for runs and 14 days for WAV cache. Change the retention with `cleanup.orphanDays` and `cleanup.wavCacheDays`.

## Delete a version that was not handed off

`discard-video` has no preview step. Take the ID and the 2 hashes from the artifact manifest.

```sh
contentkit discard-video --config ./contentkit.yaml --run-id RUN_ID \
  --artifact-id sha256:HASH --video-sha256 HASH_MP4 --metadata-sha256 HASH_METADATA --json
contentkit purge-content --config ./contentkit.yaml --run-id RUN_ID \
  --plan-sha256 HASH_PLAN --dry-run --json
```

`planSha256` is in the output of `contentkit inspect-content`.

## Back up

The kit has no backup command yet. Stop all runs before copying so the data stays consistent.

| Data | Default location | Impact if lost |
|---|---|---|
| History and dedup | `data/state/history.db` | Old sources may be rendered again. |
| Cleanup journal | `data/state/cleanup` | An unfinished cleanup cannot be continued. |
| Runs and checkpoints | `data/runs` | Cannot `resume` or render again. |
| Source snapshots | `data/snapshots` | `--snapshot-id` cannot be reused. |
| Receipts | `data/receipts` | Handed-off videos cannot be cleaned up. |
| Studio profiles | `data/studio-profiles.v1.json` | Jobs pinned to a profile version cannot run. |
| Videos | `exports` | MP4 files not yet handed off are lost. |
| Config, templates, reference voices | `contentkit.yaml`, `templates`, wherever reference voices are stored | Must be configured again. |

`history.db` uses WAL mode, so recent changes may still be in the `history.db-wal` file. Use SQLite's backup command instead of only copying the `.db` file:

```sh
sqlite3 ./data/state/history.db ".backup './history-backup.db'"
sqlite3 ./history-backup.db "PRAGMA integrity_check;"
```

The check command must print `ok`. You do not need to back up `data/cache` because the kit can recreate it. The backup may contain source content, so keep it somewhere with restricted read access.

## When something fails

Each cleanup error has its own code; for example, `artifact_pinned` means the video is being viewed or handed off. The [data cleanup error table](../05-troubleshooting/01-error-codes.md#data-cleanup) records how to handle each code.
