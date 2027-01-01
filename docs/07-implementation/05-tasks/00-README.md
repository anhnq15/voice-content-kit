---
title: Task specifications
type: reference
audience: [dev]
sources:
  - docs/07-implementation/02-status.md
last_verified: 2027-01-01
---

# Task specifications

The features in this first list are on main. Live acceptance is handled separately by the owner.

- [Workspace permissions for Studio generation](../../01-setup/03-configure-gateway.md#agent-permission-for-studio-generation) · Verified with fixture CLIs. Live acceptance pending.
- GitHub Trending with uploaded Chibi
- [Restore the video look of the original Voice UI and sync Chibi](02-ui-parity-and-chibi.md)
- [Extend video templates to match the original Voice UI](01-video-template-parity.md)
- [V17. Content versions for Content Studio](03-V17.md)
- [V18. AI account binding](04-V18.md)
- [V19. Profile check, source preview, and on-demand research](05-V19.md)
- [V20. Collect trend signals](06-V20.md)
- [V21. The trend-research skill and trend analysis](07-V21.md)
- [V22. Rank posts by trend score](08-V22.md)
- [V23. Repair-first for content gate failures and repo-tour prompt alignment](09-V23.md)
- [V24. Unified short (2-3 min) and long (5-15 min) content modes](10-V24.md)
- [V25. Episodic short series planning and per-episode generation](11-V25.md)
- [V26. Frame AI 4-phase generation for the 27 Frame library templates](12-V26.md)
- [V27. Frame wave reconciliation, per-part voice cache, and stage timings](13-V27.md) · Verified with fixtures. Long-mode chunked generation and live measurement are open.

## Content lineup and visuals (implemented, not deployed)

These tasks belong to the [content lineup and visual plan](../../../../content-studio-ui/docs/07-implementation/11-content-lineup-and-visual-plan.md), which holds the order and the dependencies. [Status](../02-status.md#content-lineup-and-visuals-v28-to-v41--2027-01-01) lists the commits, the test evidence, and what was not run.

- [V28. CVE history check, CVE text filter, and prompt limits that match the validators](14-V28.md)
- [V29. Short video length that follows the content of the source](15-V29.md)
- [V30. Content profile and template recommendation](16-V30.md)
- [V31. Weekly digests, a CVE week collector, and an even text budget](17-V31.md)
- [V32. Repository comparison and the repo-howto angle](18-V32.md)
- [V33. A series from a trend topic](19-V33.md)
- [V34. Channel logo, label, hashtags and end video for every template](20-V34.md)
- [V35. Visual style files and dark Slide tokens](21-V35.md)
- [V36. Paper Slide tokens](22-V36.md)
- [V37. Generated Tour tokens](23-V37.md)
- [V38. The swiss style and style suggestions](24-V38.md)
- [V39. Three pack styles and styles from the design library](25-V39.md)
- [V40. YouTube key check and failure reasons](26-V40.md)
- [V41. Caption and logo position per Frame template](27-V41.md)

## Channel insights

These tasks belong to the [channel insights plan](../../../../content-studio-ui/docs/07-implementation/12-channel-insights-plan.md).

- [V42. Video length and scene narration in publish-meta](28-V42.md)
- [V43. Approved editorial guidance](29-V43.md)
- [V44. DataForSEO signal adapter](30-V44.md)

Finished tasks are in the [accepted records](../06-archive/00-README.md). [Status and merge SHAs](../02-status.md) record the results, environments, and test evidence.
