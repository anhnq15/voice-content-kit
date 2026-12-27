---
title: Voice Content Kit plan
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-26
---

# Voice Content Kit plan

Voice Kit takes a source, generates a content plan, and exports video through the CLI or Node API. The milestones on this page have been implemented and accepted with fixtures, including source collection, dedup, handoff, cleanup, and 4 renderers. The [Voice Kit V1 specification](../06-specs/01-voice-kit-v1.md) records the behavior to preserve. [Status](02-status.md) records what still needs to be checked with real accounts and machines. [Slide acceptance](07-milestones/03-m2-video.md) · [Legacy integration](07-milestones/05-m4-legacy-integration.md)

## First release

- Voice Kit reads files or HTTP. When content is missing, it uses the RSS snippet or returns `needs_review`. Chromium and Firecrawl are separately configured options. Chromium is enabled only after passing the network isolation, profile, and shared lock tests.
- SQLite holds the dedup reservation before the AI call. By default it distinguishes by source, template, and language, with a per-workflow policy if you want cross-template dedup.
- Round-robin picks the provider for a new job. When a previous job has no known result, keep `dispatch_unknown` and look it up on the Gateway by `attemptId` before processing further.
- Export Vietnamese Slide, manifest, and V1 metadata. Keep the reference voice through `narration-ref` and check CPU on Ubuntu. Templates can add packs using a registered renderer.
- Cleanup checks receipts, held artifacts, and input ownership. Cleanup can be repeated after an interruption and keeps dedup. A timer considers verified orphans.

## Expansion order

| Milestone | Handoff conditions |
|---|---|
| CLI and sources | Keep the old CLI arguments; add V1 JSON, provenance, and HTTP/RSS fixtures. |
| Recovery and render | Block failover while a lost response is unreconciled, test 2 providers, apply the host lock, export MP4 and manifest atomically. |
| Cleanup | Pass fixtures for receipts, mid-run interruption, shared inputs, and artifacts being previewed. Keep dry-run mode for the first integration milestone. |
| Collectors and browser | Port GitHub Trending, `weekly`, `tech24`, and `cve` with snapshot tests. Then open optional Chromium once it passes the isolation test. |
| Renderers and packs | Port HTML Tour, Frame, and Ads through separate adapters. Frame keeps dependent assets, BGM, and outro. Ads uses the `ads-default` profile. Check media parity by fixture for each mode. |
| Chibi narrator | [Slide](../01-setup/04-prepare-media.md#slide-with-chibi) and [HTML Tour](../01-setup/04-prepare-media.md#html-tour-with-chibi) have templates. [Frame](../01-setup/04-prepare-media.md#frame-with-chibi) has a template too, per the [V13 record](06-archive/13-V13.md). |

The installation and media depend on the existing runbook. Source, config, voice reference, model cache, and artifacts have separate storage areas. The current checkout has a macOS baseline and an Ubuntu runbook; take measurements on the target machine before turning on automatic schedules. [Install on Ubuntu](../01-setup/06-ubuntu-server.md) · [Operating the 4 repos](../../../content-studio-ui/docs/06-specs/03-operations-v1.md) · [Task plan](../../../content-studio-ui/docs/07-implementation/03-task-plan.md)

## Shared Chibi profiles

Implemented. The character catalog is in [`templates/chibi-profiles.json`](../../templates/chibi-profiles.json) and the project's `chibi-profiles.json`. Slide, HTML Tour, and Frame accept `--chibi-profile` when the template has a Chibi. The kit copies the images into the run snapshot so `resume` keeps the same character. [Usage](../01-setup/04-prepare-media.md#shared-chibi-library)

## V19 · Studio integration on 2026-12-22

[Profile checks, source preview, and instant research](../07-implementation/05-tasks/05-V19.md) belong to R2. Build fd43bbf is in the package running on anhnq-sv. Studio reports that voice configuration and AI run permissions are ready.
