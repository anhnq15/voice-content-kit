# Voice Content Kit

[![CI](https://github.com/anhnq15/voice-content-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/anhnq15/voice-content-kit/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js](https://img.shields.io/badge/node-%5E22.19%20%7C%7C%20%3E%3D24-brightgreen.svg)](package.json)

A Node.js CLI and API that turns a topic, text, Markdown file, or public URL into a script, metadata, and a vertical video with Vietnamese voice-over.

The kit calls an AI model through a gateway to write the content and renders the MP4 on your own machine. It runs on its own or takes jobs from Content Studio.

## Table of contents

- [Features](#features)
- [Requirements](#requirements)
- [Quick start](#quick-start)
- [Usage](#usage)
- [Documentation](#documentation)
- [Development](#development)
- [Contributing](#contributing)
- [Security](#security)
- [License](#license)

## Features

- **Four video types** built from portable templates:

  | Type | Format | Template to try |
  |---|---|---|
  | Slide | Slides with text, diagrams, and code | `editorial-vertical` |
  | HTML Tour | A camera moving across one HTML page | `html-tour-generated` |
  | Frame | Each scene is its own HTML page | `frame-ai` |
  | Ads | Product ads built from existing images | `ads-vertical` |

- **Recoverable runs:** every run keeps a source snapshot and checkpoints, so you can inspect it with `status` and continue it with `resume`.
- **Source collection:** URL, RSS, GitHub Trending, and news collectors, with deduplication and trend-based ranking.
- **Local rendering:** voice-over, captions, and MP4 export happen on the machine where the kit is installed.
- **Verifiable handoff:** finished videos are published with a manifest and hashes.

## Requirements

| Task | Requirements |
|---|---|
| Set up a project and check templates | Node.js 22.19 or later on the 22 line, or 24 or later; npm |
| Generate content | The above, plus access to an [AI gateway](docs/01-setup/03-configure-gateway.md) |
| Render video | macOS or Linux, FFmpeg/FFprobe, Chrome Headless Shell, and `python3`. See [Prepare media](docs/01-setup/04-prepare-media.md) |

Content generation runs on macOS, Linux, and Windows. Video rendering runs only on macOS and Linux.

## Quick start

This checks the CLI and a starter template. It needs no gateway or media tools.

```sh
git clone https://github.com/anhnq15/voice-content-kit.git
cd voice-content-kit
npm ci
node src/app/cli.mjs init --dir ./my-project
node src/app/cli.mjs templates check --path ./my-project/templates/my-editorial
```

The last command succeeds if it prints JSON containing `"id": "my-editorial"`. [Try it from source](docs/01-setup/01-getting-started.md) explains each step.

To install from a release archive instead, verify its checksum and run the bundled installer: [Install from an archive](docs/01-setup/05-install-release.md) · [Ubuntu](docs/01-setup/06-ubuntu-server.md) · [Windows](docs/01-setup/07-windows.md)

## Usage

The examples use the `contentkit` command from an archive installation. From a checkout, replace `contentkit` with `node src/app/cli.mjs`.

### Configure

In `contentkit.yaml`:

1. Set `workspaceId` and `provider` to a workspace and provider you can access on the gateway.
2. Set `tokenEnv: CONTENT_AI_TOKEN` and supply the token through that environment variable.

The demo profile only checks the gateway connection. `generate` needs a provider that returns JSON matching the template's schema. See the [configuration reference](docs/01-setup/08-config-reference.md) for every key.

### Generate content

```sh
contentkit doctor --config ./my-project/contentkit.yaml
contentkit generate --config ./my-project/contentkit.yaml \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
contentkit status --config ./my-project/contentkit.yaml --run-id RUN_ID
contentkit resume --config ./my-project/contentkit.yaml --run-id RUN_ID
```

- Pass exactly one source: `--topic`, `--text`, `--file`, or `--url`.
- Paths in the config are relative to the config's directory. `--file` and `--template-path` are relative to the directory you run the CLI from.
- The source file must be inside one of the `paths.inputDirs`.
- When a template has several versions, select one with `--template ID@VERSION`.

To add a Chibi character, choose [3-step Slide](docs/01-setup/04-prepare-media.md#slide-with-chibi), [HTML Tour from a snapshot](docs/01-setup/04-prepare-media.md#html-tour-with-chibi), or [3-beat Frame](docs/01-setup/04-prepare-media.md#frame-with-chibi).

### Run output and recovery

`paths.runsDir` defaults to `data/runs` next to the config. Each run has `run.json`, `source.json`, a template snapshot, and a `generation` directory that contains `plan.json`, `script.md`, and `metadata.json` once complete. The manifest records how many characters and bytes were sent and how many source characters were trimmed to fit the prompt budget.

When the status is `dispatch_unknown`, use `resume --resend-unknown` only after you decide to send a new request.

### Render video

- `contentkit run` generates content and then renders it.
- `contentkit render --run-id RUN_ID` renders the plan from an existing run.

YAML configurations and examples for each voice type are in [Export a Slide video](docs/01-setup/04-prepare-media.md#export-slide-video).

### Other commands

| Task | Command |
|---|---|
| Save sources from RSS, GitHub Trending, or news | [`contentkit collect`](docs/04-operations/02-collect-sources.md) |
| Collect trend signals for each content area | [`contentkit trends collect`](docs/02-architecture/03-data-flow.md#collect-trend-signals) |
| Build and read trend reports | [`contentkit trends analyze`, `show`, `list`, `install-skill`](docs/04-operations/04-trend-reports.md) |
| Rank items by trend and feed keywords into the script | [`collect --sort-order trend_score`, `run --trend-topic`](docs/04-operations/02-collect-sources.md#rank-by-trends) |
| Look up old runs and dedup | `contentkit history` |
| Free disk space | [`contentkit cleanup`, `cleanup-orphans`](docs/04-operations/03-cleanup-backup.md) |

Run `contentkit --help` for all parameters, or read the [list of 29 commands](docs/02-architecture/02-features.md).

### Updating

For an archive installation, install the new version into a new directory, then verify it with `doctor` and a fixture using your current configuration. Keep config and data outside the package directory. See [Install the two artifacts](docs/01-setup/05-install-release.md#two-artifacts).

## Documentation

| Topic | Where to read |
|---|---|
| Full index | [docs/README.md](docs/README.md) |
| Architecture and data flow | [Architecture overview](docs/02-architecture/01-overview.md) |
| Error codes and messages | [Troubleshooting](docs/05-troubleshooting/01-error-codes.md) |
| Contracts and specifications | [Specifications](docs/06-specs/00-README.md) |

The full documentation is in the repository. The npm package includes only the setup pages listed in `package.json`.

**Getting help:** check `doctor` and `status` for the run ID, then compare against the error codes. When reporting a problem, include the Node.js version, commit or package version, command, run ID, and stderr, with tokens, private paths, and sensitive source content removed.

## Development

```text
src/        # CLI, pipeline, contracts, and integrations
templates/  # Sample template packs
runtime/    # Python media, Remotion, and installer
docs/       # Setup, technical docs, and specifications
tests/      # Tests, using data in fixtures/
scripts/    # Packaging, server setup, and acceptance
```

| Command | What it checks |
|---|---|
| `npm test` | Contracts, timing, recovery, contention between processes, and parity between reference docs and code |
| `npm run test:fast` | The tests that do not render video; CI runs them on every Pull Request |
| `npm run test:render` | The render tests; CI runs one job per file when code, templates, render tests, or dependencies change. The legacy golden frame tests run only outside CI |
| `npm run test:pack` | A tarball install with a fresh npm cache, run outside the repo against a read-only package, with the fixture provider called exactly once |

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md) before you start. Every change to `main` goes through a Pull Request and needs a maintainer's approval (see [`CODEOWNERS`](.github/CODEOWNERS)).

## Security

Do not open a public issue for a security vulnerability. Report it privately as described in [SECURITY.md](SECURITY.md).

## License

Released under the [MIT License](LICENSE). Copyright © 2026 Nguyễn Quốc Anh (anhnq15).

The MIT License covers the original code in this repository. Third-party components keep their own terms:

- **Templates, fonts, and presentation code:** some are Apache-2.0, SIL OFL, or retain the terms of their source project. See the [Frame library notice](templates/frame-library/NOTICE.md) and the [legacy runtime notice](runtime/legacy/NOTICE.md).
- **[Remotion](https://github.com/remotion-dev/remotion/blob/main/LICENSE.md)**, used to render video, is not MIT-licensed. It is free for individuals, non-profits, and for-profit organizations with up to 3 employees; larger companies need a company license.
- **[GSAP](https://gsap.com/standard-license/)** is distributed under its standard "no charge" license.
