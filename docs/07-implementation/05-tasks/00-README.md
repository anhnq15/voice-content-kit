---
title: Open tasks
type: reference
audience: [dev]
sources:
  - docs/07-implementation/02-status.md
last_verified: 2026-12-26
---

# Open tasks

The code for the tasks below is merged into `main`. Each task still has at least one check to run on a real machine or account.

| Task | Remaining work |
|---|---|
| GitHub Trending with uploaded Chibi | Local repo-tour fixture passed. Verify with Studio after release. Keep existing reservations. |
| [Restore the video look of the original Voice UI and sync Chibi](02-ui-parity-and-chibi.md) | Render through the real Studio per step 3 of Task 5.1. Merged at `78a0b2e`. |
| [Extend video templates to match the original Voice UI](01-video-template-parity.md) | Trial-render the new Slide options on `anhnq-sv` and through the real Studio. |
| [V17. Content versions for Content Studio](03-V17.md) | Verified with fixtures and merged at `1e298ba`. No results recorded on the target machine yet. |
| [V18. AI account binding](04-V18.md) | Verify account switching with a real provider. |
| [V19. Profile check, source preview, and on-demand research](05-V19.md) | Verify real AI account switching, and simultaneous restore of media files, profile, and DB. |
| [V20. Collect trend signals](06-V20.md) | Merged locally at `ce323e1`, verified with fixtures. Real sources not yet called. |
| [V21. The trend-research skill and trend analysis](07-V21.md) | Merged locally at `ce323e1`, verified with a fake Gateway. Not yet run with a real Gateway and provider. |
| [V22. Rank posts by trend score](08-V22.md) | Merged locally at `ce323e1`, verified with fixtures. Not yet run with a real feed and provider. |
| [V23. Repair-first for content gate failures and repo-tour prompt alignment](09-V23.md) | Verified locally with fake Gateway (`tests/v23-repair-first.test.mjs`). Not yet committed/deployed. |
| [V24. Unified short (2-3 min) and long (5-15 min) content modes](10-V24.md) | Verified locally with fixtures (`tests/v24-content-modes.test.mjs`). Not yet committed/deployed. |
| [V25. Episodic short series planning and per-episode generation](11-V25.md) | Verified locally with fixtures (`tests/v25-short-series.test.mjs`, `tests/docs-reference.test.mjs`). Verified 6/6 including CLI documentation. Not deployed. |

Finished tasks are in the [accepted records](../06-archive/00-README.md). [Status and merge SHAs](../02-status.md) record the results, environments, and test evidence.
