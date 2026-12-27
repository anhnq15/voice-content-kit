---
title: Voice Content Kit documentation
type: reference
audience: [dev, ops]
sources:
  - package.json
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/config/index.mjs
  - scripts/setup-contentkit-ubuntu.sh
  - scripts/deploy-studio-server.sh
last_verified: 2026-12-26
---

# Voice Content Kit documentation

## Reading order

1. [Setup and first run](01-setup/00-README.md). Install the tools, verify the first run, and configure for your environment.
2. [Architecture and features](02-architecture/00-README.md). Read the overview first, then look up the features, flows, and limits found in the repo.
3. [Operations](04-operations/00-README.md). Deploy, collect sources, clean up data, and back up.
4. [Business specifications](06-specs/00-README.md). Look up rules, states, and contracts for each capability.
5. [Troubleshooting](05-troubleshooting/00-README.md). Identify the error group before looking up messages and specific checks.
6. [Implementation tracking](07-implementation/00-README.md). Look up the open roadmap, acceptance evidence, and saved SDD records.
7. [Design reviews](08-reviews/00-README.md). Look up the reports used to assess design decisions.

## For developers

| Standard section | File to use |
|---|---|
| [01-setup/01-getting-started.md](01-setup/01-getting-started.md) | Create a project and check a template from source. |
| [01-setup/02-environment.md](01-setup/02-environment.md) | Gateway, token, cache, state directory, and render lock. |
| [01-setup/08-config-reference.md](01-setup/08-config-reference.md) | Every key in `contentkit.yaml`. |
| [02-architecture/01-overview.md](02-architecture/01-overview.md) | The components from source collection to data cleanup. |
| [02-architecture/02-features.md](02-architecture/02-features.md) | 24 CLI commands, 4 video types, and the Node API. |
| [02-architecture/03-data-flow.md](02-architecture/03-data-flow.md) | From source and plan to MP4, then to the cleanup step. |
| [02-architecture/04-limits.md](02-architecture/04-limits.md) | File size, prompt, number of plan repairs, and timeouts. |
| [02-architecture/05-video-layout.md](02-architecture/05-video-layout.md) | Chibi zone, timeline timing, fonts, and golden frames. |
| [05-troubleshooting/00-README.md](05-troubleshooting/00-README.md) and [error-codes.md](05-troubleshooting/01-error-codes.md) | Classify symptoms and look up errors. |
| Terminology | The [glossary](glossary.md) explains run, plan, checkpoint, and artifact. |

## For installers and operators

| Standard section | File to use |
|---|---|
| Setup from a release | [Install from an archive](01-setup/05-install-release.md) covers verifying the checksum and installing the package. |
| Configuration after install | [Gateway](01-setup/03-configure-gateway.md) for content generation. [Media](01-setup/04-prepare-media.md) for Slide, HTML Tour, Frame, and Ads, with Chibi template instructions. |
| Setup by host | [Ubuntu](01-setup/06-ubuntu-server.md) and [Windows](01-setup/07-windows.md) hold the installation instructions for each operating system. Windows only packages and generates content. |
| Deploy | [Deploy and rollback](04-operations/01-deploy-rollback.md) covers updating the Studio machine. |
| Sources | [Collect sources](04-operations/02-collect-sources.md) covers RSS, GitHub Trending, and news. |
| Disk and backup | [Clean up data and back up](04-operations/03-cleanup-backup.md) covers choosing a cleanup command and backing up SQLite. |

The repo has scripts to build, set up a machine, and update the Studio machine (run by hand), along with GitHub Actions CI ([`.github/workflows/ci.yml`](../.github/workflows/ci.yml)) that runs `npm run test:fast` on the `main` branch and on Pull Requests, and `npm run test:render` when code, templates, tests, or dependencies change. The repo has no monitoring configuration yet. The kit has no user permissions, so there are no role-based guides.

## Other documents

| When you need to | Where to read |
|---|---|
| Look up the Content Studio contract, portable kit design, or cleanup policy | [Business specifications](06-specs/00-README.md) links to the corresponding design documents. |
| Look up what has been accepted, the M0–M4 milestones, and the next roadmap | [Implementation tracking](07-implementation/00-README.md) links to status, plans, and evidence by milestone. |
| Check the assessments made before the kit was split out | [Design reviews](08-reviews/00-README.md) links to the historical review reports. |

The npm archive carries only some of the setup pages. Use a checkout to open this full table of contents.
