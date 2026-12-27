# Voice Content Kit

## 1. Introduction

Voice Content Kit is a Node.js CLI that creates scripts, metadata, and vertical videos with Vietnamese voice-over. The kit takes a topic, text, a Markdown file, or a public URL, calls an AI through a Gateway to write the content, then renders the MP4 on the machine where the kit is installed. You can use the kit on its own or have it take jobs from Content Studio.

| Video type | Format | Template to try |
|---|---|---|
| Slide | Slides with text, diagrams, and code | `editorial-vertical` |
| HTML Tour | A camera moving across one HTML page | `html-tour-generated` |
| Frame | Each scene is its own HTML page | `frame-ai` |
| Ads | Product ads built from existing images | `ads-vertical` |

Content generation commands run on macOS, Linux, and Windows. Video render commands run only on macOS and Linux.

```text
src/        # CLI, pipeline, contracts, and integrations
templates/  # Sample template packs
runtime/    # Python media, Remotion, and installer
docs/       # Setup, technical docs, and specifications
tests/      # Tests, using data in fixtures/
scripts/    # Packaging, server setup, and acceptance
```

## 2. Installation and first run

You need Node.js 22.19 or later on the 22 line, or 24 or later. Run the following commands from a checkout. They do not need a Gateway or media tools.

```sh
npm ci
node src/app/cli.mjs init --dir './Dự án nội dung'
node src/app/cli.mjs templates check --path './Dự án nội dung/templates/my-editorial'
```

The last command succeeds if it prints JSON containing `"id": "my-editorial"`. [Try it from source](docs/01-setup/01-getting-started.md) explains each step.

If you already have an archive, verify the checksum and run the bundled installer. [Install from an archive](docs/01-setup/05-install-release.md) · [Ubuntu](docs/01-setup/06-ubuntu-server.md) · [Windows](docs/01-setup/07-windows.md)

## 3. Usage

### Generate content

The examples below use the `contentkit` command from an archive installation. When running from a checkout, replace `contentkit` with `node src/app/cli.mjs`.

In `contentkit.yaml`, change `workspaceId` and `provider` to a workspace and provider you have access to on the wrapper, then set `tokenEnv: CONTENT_AI_TOKEN` and supply the token through the environment variable. The demo profile is for checking the wrapper connection. To run `generate`, choose a provider that returns JSON matching the template's schema.

```sh
contentkit doctor --config './Dự án nội dung/contentkit.yaml'
contentkit generate --config './Dự án nội dung/contentkit.yaml' \
  --template my-editorial --topic 'Tên miền ví dụ dùng để làm gì?'
contentkit status --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
contentkit resume --config './Dự án nội dung/contentkit.yaml' --run-id RUN_ID
```

Use exactly one source among `--topic`, `--text`, `--file`, and `--url`. Paths in the config are relative to the directory that contains the config. `--file` and `--template-path` are relative to the directory you call the CLI from. The source file must be inside one of the `paths.inputDirs`. When a template has several versions, select one with `--template ID@VERSION`.

To generate content with a Chibi character, choose [3-step Slide](docs/01-setup/04-prepare-media.md#slide-with-chibi), [HTML Tour from a snapshot](docs/01-setup/04-prepare-media.md#html-tour-with-chibi), or [3-beat Frame](docs/01-setup/04-prepare-media.md#frame-with-chibi).

`paths.runsDir` defaults to `data/runs` next to the config. Each run has `run.json`, `source.json`, a template snapshot, and a `generation` directory that contains `plan.json`, `script.md`, and `metadata.json` once complete. The manifest records the number of characters/bytes sent and the number of source characters trimmed to stay within the prompt budget. When the status is `dispatch_unknown`, use `resume --resend-unknown` only after you decide to send a new request.

### Render video

`contentkit run` generates content and then renders it. `contentkit render --run-id RUN_ID` uses the plan from an existing run. YAML configurations and examples for each voice type are in the [media preparation guide](docs/01-setup/04-prepare-media.md#export-slide-video). [Gateway configuration](docs/01-setup/03-configure-gateway.md#choose-a-gateway) describes the wrapper profile and the compatible transport.

### Other commands

| Task | Command |
|---|---|
| Save sources from RSS, GitHub Trending, or news | `contentkit collect`, see [Collect sources](docs/04-operations/02-collect-sources.md) |
| Collect trend signals for each content area | `contentkit trends collect`, see [Collect trend signals](docs/02-architecture/03-data-flow.md#collect-trend-signals) |
| Build a trend report from a signal bundle with a research agent | `contentkit trends analyze`, `show`, `list`, `install-skill`, see [Refresh the trend report](docs/04-operations/04-trend-reports.md) |
| Rank items by trend, feed keywords into the script | `contentkit collect --sort-order trend_score`, `contentkit run --trend-topic`, see [Rank by trends](docs/04-operations/02-collect-sources.md#rank-by-trends) |
| Look up old runs and dedup | `contentkit history` |
| Free disk space | `contentkit cleanup`, `contentkit cleanup-orphans`, see [Clean up data and back up](docs/04-operations/03-cleanup-backup.md) |

The [list of 29 commands](docs/02-architecture/02-features.md) describes what each command does.

### Testing

`npm test` checks contracts, timing, recovery, and contention between processes, and compares the reference pages against the code. `npm run test:pack` uses the tarball installer with a fresh npm cache. The test runs the CLI outside the repo, uses a read-only package, and confirms that the fixture provider is called only once.

## 4. Updating

For an archive installation, use a new install directory for the new version, then verify with `doctor` and a fixture using the project's current configuration. Keep config and data outside the package directory. [Install the two artifacts](docs/01-setup/05-install-release.md#two-artifacts)

## 5. Detailed documentation

Read the [documentation index](docs/README.md) to look up the CLI, configuration, architecture, operations, acceptance history, and specifications. The full index is in the checkout; the npm package includes only the setup pages listed in `package.json`.

## 6. Troubleshooting and support

Check `doctor` and `status` by run ID, then compare against the [error codes and messages](docs/05-troubleshooting/01-error-codes.md). When you hand an error to someone else, send the Node version, the commit or package version, the command, the run ID, and stderr with tokens, private paths, and sensitive source content removed.

## 7. Open source, contributing, and security

- **License:** The project is released under the [MIT License](LICENSE). Third-party templates and fonts keep their own licenses and attribution in [`templates/frame-library/NOTICE.md`](templates/frame-library/NOTICE.md) and [`runtime/legacy/NOTICE.md`](runtime/legacy/NOTICE.md).
- **Contributing:** See the guide in [CONTRIBUTING.md](CONTRIBUTING.md) and the code of conduct in [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Every change to the `main` branch goes through a Pull Request and needs approval from a maintainer (`@anhnq15`, see [`.github/CODEOWNERS`](.github/CODEOWNERS)).
- **Security:** Do not open a public issue for a security vulnerability. See the private reporting process in [SECURITY.md](SECURITY.md).
