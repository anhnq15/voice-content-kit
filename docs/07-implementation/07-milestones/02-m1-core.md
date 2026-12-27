---
title: M1 · Content generation core
type: reference
audience: [dev]
sources:
  - docs/06-specs/01-voice-kit-v1.md
  - docs/07-implementation/02-status.md
last_verified: 2026-12-14
---

# M1 · Content generation core

The CLI runs with a built-in template or a user-created template. Both transports share one pipeline. The two content schemas supported in M1 are `slide-plan/v1` and `content/v1`. [How to install and run the CLI](../../../README.md)

| Gate | Result |
|---|---|
| Contract and source | 22 tests pass. Cases include files and templates with Unicode names, mixed public/private IP DNS, redirect rechecking, request limits, Firecrawl fallback, symlink checks, and JSON/SSE and chat-completions JSON/SSE wrappers. |
| Recovery | The three cases of losing the connection before `run.started`, after `run.started`, and after receiving all the text but missing `run.completed` all save `dispatch_unknown`. The number of gateway calls stays at 1 after a normal `resume` and rises to 2 after confirming a resend. |
| Trial install | A 27-file tarball installs into a temporary prefix. The smoke test calls the CLI from a directory outside the repo through `init`, `templates list/check`, `doctor`, `generate`, `status`, and `resume`. |
| Real wrapper and provider | The initialized template runs through the baseline wrapper's SSE with Codex in an isolated workspace. The CLI writes a validated plan after 14.735 seconds. The payload has 3,650 Unicode characters and 3,917 UTF-8 bytes. |
| Public URL | `https://example.com/` runs through the real reader and the baseline wrapper, with a fixture provider returning the M0 plan. The manifest stores the final URL. The payload has 3,694 Unicode characters and 3,903 UTF-8 bytes. |

The local run used macOS arm64 and Node 25.9.0. The CI workflow at that time configured Node 22 and 24, and was removed in `f38408c`. The clean video install gate on Linux x86_64, the two-machine connection, and the media runtime check belong to M3.

## Reproduce

```sh
npm ci
npm test
npm run test:pack
env PYTHONDONTWRITEBYTECODE=1 PYTHONPATH=../ai-cli-wrapper/src \
  ../ai-cli-wrapper/.venv/bin/python scripts/check-m1-wrapper.py --url https://example.com/
```

Replace `--url` with `--live-binary /path/to/native/codex --auth /path/to/auth.json` to check a real Codex with the public M0 fixture text. The script starts the wrapper on a dynamic loopback port, creates a temporary workspace and token, uses the credential in the provider's temporary home, and cleans up after the check.
