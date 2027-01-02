# Agent guide for voice-content-kit

This repo implements the content and video generation kit. The existing source to compare against lives in two sibling projects.

| Part | Path from this repo root |
|---|---|
| Original Voice UI, used to compare visuals and behavior | `../create-video-from-md/my-ai-news-video` |
| Content Studio, which calls the kit and holds the shared plan | `../content-studio-ui` |
| AI gateway | `../../10-ai-kit/ai-cli-wrapper` |

Read in this order before implementing.

1. [Implementation status](docs/07-implementation/02-status.md) and [open tasks](docs/07-implementation/05-tasks/00-README.md)
2. [Voice Kit V1 specification](docs/06-specs/01-voice-kit-v1.md) and [cleanup policy](docs/06-specs/02-cleanup-policy.md)
3. [Architecture overview](docs/02-architecture/01-overview.md)

Milestones M0 through M4 are accepted. The [portable kit design](docs/06-specs/03-portable-kit-design.md), the [original plan](docs/07-implementation/06-archive/10-portable-kit-plan.md), and the [independent review](docs/08-reviews/01-2026-12-03-portable-kit-design.md) are records for looking up design rationale. Implement the tasks the user assigns and verify each module before connecting it to the next one.

Make implementation changes in this repo. Use the projects in the table for reading and comparison. Changes to the source project, the gateway, or the 17:30 Orca schedule need their own task or explicit instructions in the current turn. Test the scheduler with a fixture store and publisher.

If the source checkout is located elsewhere, find the actual path on the machine before running commands. The runtime configuration file provides the gateway URL, data paths, and media tools. Do not write tokens or personal machine paths into default configuration.

For VieNeu runtime checks, upgrades, or rollback on the Ubuntu render host, use the [VieNeu operations runbook](docs/04-operations/05-upgrade-vieneu.md).

## Plan, docs, and verification discipline

- **After finishing an item, update the plan and docs right away, before reporting it done (without being reminded):** after each task, feature batch, or operations/infrastructure item, update all of the following together: the progress table in the related plan (`docs/08-reviews/*`, `docs/07-implementation/05-tasks/*`, and the shared plan at [`../content-studio-ui/docs/07-implementation/03-task-plan.md`](../content-studio-ui/docs/07-implementation/03-task-plan.md) when the task includes changes to that repo), the implementation status ([`docs/07-implementation/02-status.md`](docs/07-implementation/02-status.md)), and the affected specification/setup docs (`docs/06-specs/*`, `docs/01-setup/*`, `docs/04-operations/*`), and also record any optional items not yet done.
- **Verify directly before proposing or concluding:** always check actual file paths, environment variables, installed packages, and service state (including on `anhnq-sv`) instead of guessing; run the corresponding tests/smoke checks before you commit and push `main`.
- **Reference pages are tested:** when you add a CLI command, error code, environment variable, or config key, update the corresponding reference page. `tests/docs-reference.test.mjs` compares these lists with the code.
- **Do not leak secrets:** never print, log, save to a DB, or commit tokens, API keys, OAuth secrets, or proxy secrets.

## Documentation language

Write documentation (`docs/`, README files, `llms.txt`, this file) in English. Quote Vietnamese UI text verbatim with a short English gloss.
