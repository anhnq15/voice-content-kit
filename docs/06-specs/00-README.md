---
title: Voice Content Kit specifications
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/06-specs/02-cleanup-policy.md
  - docs/06-specs/03-portable-kit-design.md
last_verified: 2026-12-26
---

# Voice Content Kit specifications

Look up Voice Kit rules for source reading, dedup, failover, render, and artifact cleanup.

1. [Voice Kit V1](01-voice-kit-v1.md). Contracts for sources, AI, media, and artifacts in the Content Studio flow.
2. [Cleanup policy](02-cleanup-policy.md). Cleanup conditions and file retention periods on the render host.
3. [Portable kit design](03-portable-kit-design.md). Service, template, and artifact boundaries from the kit split.

[Implementation tracking](../07-implementation/00-README.md) records open tasks, merge SHAs, and where to find accepted records.

## V19 · Studio integration 2026-12-22

[Profile validation, source preview, and on-demand research](../07-implementation/05-tasks/05-V19.md) belongs to R2. Version fd43bbf is in the package currently running on anhnq-sv. Studio reports that the voice configuration and permission to run AI are ready.
