---
title: Operating Voice Content Kit
type: reference
audience: [ops, dev]
sources:
  - scripts/deploy-studio-server.sh
  - src/app/cli.mjs
last_verified: 2026-12-26
---

# Operating Voice Content Kit

1. [Deploy and roll back on the Studio machine](01-deploy-rollback.md). Ship new kit and Studio commits to the render host, then restore the previous build when needed.
2. [Collect sources](02-collect-sources.md). Read URLs, RSS, GitHub Trending, and news collectors into snapshots.
3. [Clean up data and back up](03-cleanup-backup.md). Free disk space based on receipts and back up data that cannot be recreated.
4. [Refresh the trend report](04-trend-reports.md). Collect signals, analyze them with a research agent, and read the report.
5. [Upgrade or roll back VieNeu on Ubuntu](05-upgrade-vieneu.md). Verify the active Python, compare voice output in a separate venv, and switch the project profiles.

> TODO(docs): The repo has no monitoring configuration, alert thresholds, or on-call owner yet. The operator needs to provide them.
