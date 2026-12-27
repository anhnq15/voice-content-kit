---
title: Set up Voice Content Kit
type: reference
audience: [dev, ops]
sources:
  - package.json
  - src/app/cli.mjs
  - docs/01-setup/05-install-release.md
last_verified: 2026-12-26
---

# Set up Voice Content Kit

- [Start from source](01-getting-started.md) creates a sample project and checks a template without media or AI.
- [Environment variables](02-environment.md) lists the variables for the Gateway, token, cache, state directory, and render lock.
- [Install from a release package](05-install-release.md) uses an archive with a checksum.
- [Gateway configuration](03-configure-gateway.md) covers a wrapper on the same machine, TLS, and profile selection.
- [Media preparation](04-prepare-media.md) covers installing the tools and creating an MP4 from a plan, with content generation examples for [Slide with Chibi](04-prepare-media.md#slide-with-chibi), [HTML Tour with Chibi](04-prepare-media.md#html-tour-with-chibi), and how to [change the character](04-prepare-media.md#swap-the-chibi-character).
- [Ubuntu setup](06-ubuntu-server.md) covers preparing a render host. [Windows](07-windows.md) only packages and generates content.
- [contentkit.yaml reference](08-config-reference.md) lists every configuration key.

## Reading order

1. [Try Voice Content Kit from source](01-getting-started.md)
2. [Voice Content Kit environment variables](02-environment.md)
3. [Configure the gateway for Voice Content Kit](03-configure-gateway.md)
4. [Prepare media and render video](04-prepare-media.md)
5. [Install Voice Content Kit from a release package](05-install-release.md)
6. [Install Ubuntu Server directly for Voice Content Kit](06-ubuntu-server.md)
7. [Package and generate content on Windows](07-windows.md)
8. [contentkit.yaml reference](08-config-reference.md)
