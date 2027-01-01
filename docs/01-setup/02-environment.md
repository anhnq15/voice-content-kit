---
title: Voice Content Kit environment variables
type: reference
audience: [dev, ops]
sources:
  - src/config/index.mjs
  - src/services/source.mjs
  - src/services/media/settings.mjs
  - src/adapters/process.mjs
  - src/services/host-lock.mjs
  - runtime/render.mjs
  - runtime/setup-media.sh
  - runtime/cache-media.py
  - scripts/setup-contentkit-ubuntu.sh
last_verified: 2027-01-01
---

# Voice Content Kit environment variables

## Gateway, tokens, and cache

| Variable | When to use it | Default | Source |
|---|---|---|---|
| `CONTENTKIT_AI_PROFILE` | Select a declared profile and pin calls to it. | `ai.active` or `wrapper` | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_AI_BASE_URL` | Override the gateway URL of every profile in `ai.profiles`. | The profile's `baseUrl` | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_FRAME_CONCURRENCY` | Cap parallel AI calls during Frame AI `frame.html` and `frame.review` phases (`1..16`, clamped by Gateway `/v1/service/parallel` `maxParallel`). Set `1` to force sequential calls. | Auto-scaled from Gateway `maxParallel` (up to `8`; `1` if unsupported) | [Pipeline](../../src/pipeline/generate.mjs) |
| `CONTENTKIT_RENDER_CONCURRENCY` | Host default for the number of browser tabs Remotion draws frames with (`1..16`, capped at the CPU count). It only affects the render step on this machine and has nothing to do with the Gateway. A caller overrides it per run with `renderConcurrency` in `--video-settings`. | `1` | [Render worker](../../runtime/render.mjs) |
| `CONTENT_AI_TOKEN`, `LEGACY_AI_TOKEN` | Example names in the YAML. The CLI reads the name chosen by `ai.profiles.*.tokenEnv` before sending. A token is required when the configured endpoint requires authentication. | No default | [Config](../../src/config/index.mjs) |
| Name set in `source.firecrawl.tokenEnv` | Provide a separate Firecrawl token when the optional URL source is enabled. | Off when not configured | [Reader](../../src/services/source.mjs) |
| `CONTENTKIT_YOUTUBE_API_KEY` | YouTube Data API v3 key for the `youtube-search` adapter of `trends collect` and for `trends check-signal`. Create the key in Google Cloud Console after enabling YouTube Data API v3. Each seed keyword takes one of the 100 daily `search.list` calls and at most one of the 10,000 daily units shared by the other methods. | Unset; the adapter reports `source_not_configured` | [Signal collection](../../src/pipeline/trends-collect.mjs) |
| `CONTENTKIT_DATAFORSEO_LOGIN`, `CONTENTKIT_DATAFORSEO_PASSWORD` | API login and API password of a DataForSEO account for the `dataforseo` adapter of `trends collect`. The API password is on the [API access page](https://app.dataforseo.com/api-access) and differs from the account password. Both travel only in the `Authorization` header. Limits and prices are in the [config reference](08-config-reference.md#dataforseo). | Unset; the adapter reports `source_not_configured` | [Adapter](../../src/services/trends/signals/dataforseo.mjs) |
| `HF_HOME` | Absolute path to the model cache. Use the same value when preparing media and when rendering. | Decided by the cache/model tooling; the Ubuntu setup config sets a project-specific one | [Media preparation script](../../runtime/setup-media.sh) |
| `HF_HUB_CACHE` | Not used with the kit. The media preparation script stops if this variable is set, so run `unset HF_HUB_CACHE` first. | Unset | [Media preparation script](../../runtime/setup-media.sh) |
| `NODE_EXTRA_CA_CERTS` | Path to the internal CA PEM for the Node process when calling a TLS gateway. | Follows the Node environment | [TLS guide](03-configure-gateway.md#gateway-over-tls) |

The CLI removes `CONTENTKIT_YOUTUBE_API_KEY`, the two `CONTENTKIT_DATAFORSEO_*` variables, `CONTENT_STUDIO_LOCK_TOKEN`, and every variable named by a `tokenEnv` in the config from its own environment right after it loads the config. No child process, such as Chromium, FFmpeg, or a lock holder, receives them. Other secrets in the environment are not known to the kit and are still inherited. A program that imports the kit gets the same protection by calling `detachSecretEnv(config)` after `loadConfig`; `config.env` keeps the values.

## State directories

The 4 variables below override the corresponding values in the `paths` group of `contentkit.yaml`. Relative paths resolve from the directory where you invoke the CLI. The "data directory" is the parent directory of `paths.runsDir`, `data` by default.

| Variable | When to use it | Default | Source |
|---|---|---|---|
| `CONTENTKIT_HISTORY_DB` | Set the SQLite file that stores history and dedup state. | `state/history.db` in the data directory | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_RECEIPTS_DIR` | Set the handoff receipt directory that `cleanup` reads. | `receipts` in the data directory | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_PINS_DIR` | Set the directory of pins that hold artifacts being viewed or handed off. | `pins` in the data directory | [Config](../../src/config/index.mjs) |
| `CONTENTKIT_CLEANUP_DIR` | Set the cleanup log directory. | `state/cleanup` in the data directory | [Config](../../src/config/index.mjs) |

## Render lock

The kit uses a shared lock so that each machine renders only 1 video at a time. The lock requires Python 3 and runs only on Linux and macOS.

| Variable | When to use it | Default | Source |
|---|---|---|---|
| `PYTHON3_BIN` | Point to Python 3 when `python3` is not in `PATH`. | `python3` | [Render lock](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_FILE` | Change the lock file. Studio and the kit on the same machine must use the same value. | `~/content-studio-data/locks/heavy-work.lock` | [Render lock](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_STATE_DIR` | Change the directory for lock state and logs. | `~/content-studio-data/locks/state` | [Render lock](../../src/services/host-lock.mjs) |
| `CONTENT_STUDIO_LOCK_TOKEN` | Set by Studio to hand a held lock to the kit. Do not set it by hand or write it to logs. | Unset | [Render lock](../../src/services/host-lock.mjs) |

## Troubleshooting

When the gateway returns `401`, check the profile actually in use and the variable name in `tokenEnv`. When an offline render cannot find a model, compare `HF_HOME` between the cache setup and the run. [Troubleshooting](../05-troubleshooting/00-README.md)

`CONTENTKIT_WORKSPACE_TIMEOUT` set to `1` by Studio enables workspace timeout lookup before non-research AI CLI Wrapper requests. Voice Kit waits 60 seconds longer than the returned limit. An unavailable or older Gateway falls back to the profile timeout.

`CONTENTKIT_AGENT_WORKSPACE` names the single workspace for agent execution. Studio passes `content-generation`. The Gateway must also advertise `allowAgent: true` for the same workspace. Unset by default. Explicit trend policies take precedence.
