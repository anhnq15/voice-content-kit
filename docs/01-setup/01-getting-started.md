---
title: Try Voice Content Kit from source
type: tutorial
audience: [dev]
sources:
  - package.json
  - package-lock.json
  - src/app/cli.mjs
  - templates/editorial-vertical/template.yaml
last_verified: 2026-12-13
---

# Try Voice Content Kit from source

You need Git, npm, and Node.js 22 (22.19.0 or later) or Node.js 24 or later, as set by `engines` in the [manifest](../../package.json). This walkthrough creates a sample project in a temporary directory and checks a template. Only the dependency installation step needs the npm registry, and only when the cache does not have the packages yet.

1. Go to the root of the `voice-content-kit` checkout and install from the lockfile.

   ```sh
   npm ci
   ```

2. Initialize a project and check the template you just created.

   ```sh
   voice_demo_dir="$(mktemp -d)"
   node src/app/cli.mjs init --dir "$voice_demo_dir/project"
   node src/app/cli.mjs templates check --path "$voice_demo_dir/project/templates/my-editorial"
   ```

3. `init` prints the paths to `contentkit.yaml` and the starter pack. `templates check` prints JSON with `"id": "my-editorial"` and the asset list. If a command returns an error, check the [troubleshooting tree](../05-troubleshooting/00-README.md).

This step checks the CLI and the template. To create a clip with voice-over, set up a gateway for `generate`, or install the media tools and use an existing plan for `render`. [Install from a package and prepare media](05-install-release.md)
