---
title: Voice Content Kit acceptance evidence
type: reference
audience: [dev]
sources:
  - docs/07-implementation/07-milestones/01-m0-baseline.md
  - docs/07-implementation/07-milestones/02-m1-core.md
  - docs/07-implementation/07-milestones/03-m2-video.md
  - docs/07-implementation/07-milestones/04-m3-release.md
  - docs/07-implementation/07-milestones/05-m4-legacy-integration.md
  - docs/07-implementation/07-milestones/06-ubuntu-arm64-acceptance.md
  - docs/07-implementation/07-milestones/07-ui-parity-anhnq-sv.md
last_verified: 2026-12-19
---

# Voice Content Kit acceptance evidence

- [M0 · Baseline](01-m0-baseline.md) keeps the source snapshot, fixtures, and reference limits.
- [M1 · Core](02-m1-core.md) records the CLI and Gateway results.
- [M2 · Media](03-m2-video.md) records TTS, captions, and headless Slide.
- [M3 · Release](04-m3-release.md) records the installer bundle and its tests. [Ubuntu ARM64 in OrbStack](06-ubuntu-arm64-acceptance.md) records a rerun on a virtual machine.
- [M4 · Legacy integration](05-m4-legacy-integration.md) records the bridge fixture and scheduler handoff.
- [Image comparison and presenter area on `anhnq-sv`](07-ui-parity-anhnq-sv.md) records SSIM results for Slide, HTML Tour, `repo-frame`, and the Frame library on the Ubuntu render host, plus three fixed machine-dependent bugs.

[Status](../02-status.md) summarizes the scope that has evidence for each milestone.

The commands in these records are kept as they were at acceptance time, when `ai-cli-wrapper` sat next to this repo. When you rerun them, replace `../ai-cli-wrapper` with the path of the wrapper on your machine. The package build command needs wrapper commit `14696b4`.
