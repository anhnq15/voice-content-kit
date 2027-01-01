---
title: contentkit.yaml reference
type: reference
audience: [dev, ops]
sources:
  - src/contracts/config.v1.schema.json
  - src/contracts/ai-account-policy.v1.schema.json
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/services/template.mjs
  - src/services/collectors/github-trending.mjs
last_verified: 2026-12-26
---

# contentkit.yaml reference

`contentkit init` creates this file. The kit rejects keys that are not listed here and values of the wrong type. Relative paths are resolved from the directory that contains `contentkit.yaml`. After you edit the file, run `contentkit doctor --config ./contentkit.yaml` to check it again.

This example adds a fallback Gateway, keeps data on another drive, and turns off the Ads video type:

```yaml
schemaVersion: 1
paths:
  runsDir: /srv/contentkit/data/runs
  outputDir: /srv/contentkit/exports
capabilities:
  disabledRenderers: [ads-video]
ai:
  active: chinh
  strategy: fixed
  order: [chinh, du-phong]
  profiles:
    chinh:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: codex
      tokenEnv: CONTENT_AI_TOKEN
    du-phong:
      transport: ai-cli-wrapper
      baseUrl: http://127.0.0.1:8893
      workspaceId: content-generation
      provider: claude
      tokenEnv: CONTENT_AI_TOKEN
```

[`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs) compares the keys below with the schema.

## Version and paths

"Data directory" means the parent directory of `paths.runsDir`.

| Key | Default | Meaning |
|---|---|---|
| `schemaVersion` | Required, must be 1 | Format version of the file. |
| `paths.inputDirs` | `[inputs]` | Directories that `--file` may read from. |
| `paths.assetDirs` | `[assets]` | Asset directories that cleanup commands must not delete. |
| `paths.templateDirs` | `[templates]` | Directories that contain custom templates. |
| `paths.runsDir` | `data/runs` | Where runs and checkpoints are kept. |
| `paths.outputDir` | `exports` | Where MP4 files are exported. |
| `paths.cacheDir` | `data/cache` | Voice and render bundle cache. |
| `paths.historyDb` | `state/history.db` in the data directory | SQLite database for history and dedup. |
| `paths.receiptsDir` | `receipts` in the data directory | Handoff receipts used during cleanup. |
| `paths.pinsDir` | `pins` in the data directory | Locks that hold artifacts in use. |
| `paths.cleanupDir` | `state/cleanup` in the data directory | Cleanup journal. |
| `paths.chibiProfiles` | `chibi-profiles.json` | The project's Chibi character catalog. |

## Cleanup and dedup

| Key | Default | Meaning |
|---|---|---|
| `cleanup.orphanDays` | 7 | Days before a failed or abandoned run is considered for cleanup. |
| `cleanup.wavCacheDays` | 14 | Days before unused WAV cache is considered for cleanup. |
| `cleanup.cleanupDir` | Unset | Old name of `paths.cleanupDir`, used only when that key is empty. |
| `dedup.workflowScope` | `default` | Dedup scope. Two schedules with different names do not block each other. |
| `dedup.policy` | `default` | `default` dedups by source, template, and language. `source_only` considers only the source. `source_template_language` behaves like `default`. |
| `dedup.releaseOnVerifiedPreEffectFailure` | `false` | When on, releases the reservation if the run fails before anything is sent to the AI. |

## Tools, voice, and captions

| Key | Default | Meaning |
|---|---|---|
| `tools.ffmpegBin` | `ffmpeg` | FFmpeg program. |
| `tools.ffprobeBin` | `ffprobe` | FFprobe program. |
| `tools.browserBin` | Found automatically in `PATH` | Chrome Headless Shell (recommended) or Chromium. See [Choose the browser](04-prepare-media.md#choose-the-browser). |
| `tools.whisperBin` | `whisper-cli` | Whisper.cpp program for `word` captions. |
| `tts.defaultProfileByLanguage.vi` | None | Default voice profile ID for Vietnamese. |
| `tts.defaultProfileByMode.ads` | `ads-default` | Default voice profile ID for Ads video. |
| `tts.profiles.*.engine` | Required, must be `vieneu` | Speech synthesizer. |
| `tts.profiles.*.language` | Required, must be `vi` | Language of the voice. |
| `tts.profiles.*.pythonBin` | Required | Python in the prepared media environment. |
| `tts.profiles.*.model` | Required | Model name, or a model directory that starts with a dot. |
| `tts.profiles.*.modelRevision` | The kit's pin | 40-character model commit. Required for any model other than the bundled one. |
| `tts.profiles.*.tempo` | 1 | Reading speed, from 0.5 to 2. |
| `tts.profiles.*.backend` | `onnx` | Accepts only `onnx`. |
| `tts.profiles.*.device` | `cpu` | Accepts only `cpu`. |
| `tts.profiles.*.precision` | `int8` | Accepts only `int8`. |
| `tts.profiles.*.voice.kind` | Required | `model-default`, `preset`, or `reference`. |
| `tts.profiles.*.voice.name` | None | Name of a built-in voice, required with `preset`. |
| `tts.profiles.*.voice.audioPath` | None | Reference voice file, required with `reference`. |
| `captions.mode` | `segment` | `segment`, `word`, or `disabled`. |
| `captions.language` | `vi` | Must match the narration language when captions are on. |
| `captions.modelPath` | None | Whisper model, required with `word`. |
| `render.background` | `#163453` | Background color as `#RRGGBB`. A pack can set its own default color. |
| `render.accent` | `#89ead1` | Accent color as `#RRGGBB`. A pack can set its own default color. |

If you declare the `captions` group, you must set both `mode` and `language`.

## Read sources

| Key | Default | Meaning |
|---|---|---|
| `source.firecrawl.enabled` | On when `tokenEnv` is set | Set to `false` to turn Firecrawl off temporarily. |
| `source.firecrawl.tokenEnv` | None | Name of the environment variable that holds the Firecrawl token. |
| `source.chromium.enabled` | `false` | Read pages that need JavaScript with Chromium on Linux. |
| `source.chromium.timeoutMs` | 5000 | Maximum time for one read, in milliseconds. |
| `source.chromium.lockWaitMs` | 0 | Time to wait for the render lock. |
| `source.chromium.settleMs` | 250 | Time to wait for the page to settle. |
| `source.chromium.maxBytes` | 2000000 | Maximum bytes for one read. |
| `source.chromium.maxRedirects` | 4 | Maximum number of redirects. |
| `source.chromium.maxSubresources` | 60 | Maximum number of page subresources. |
| `source.chromium.browserBin` | `/usr/lib/chromium/chromium` | Must be inside `/usr/lib/` or `/opt/contentkit-reader/`. |
| `source.githubTrending.windows` | `[daily, weekly, monthly]` | Time windows to read. You can append a language, as in `daily:python`. |
| `source.githubTrending.language` | All languages | Filter by programming language. |
| `source.githubTrending.limit` | 5 | Maximum number of repos, from 1 to 50. |
| `source.githubTrending.trendingBaseUrl` | `https://github.com/trending` | Address of the Trending page. |
| `source.githubTrending.readmeBaseUrl` | `https://raw.githubusercontent.com` | Address for downloading READMEs. |
| `source.githubTrending.minDescriptionChars` | 80 | Minimum description length in characters. |
| `source.githubTrending.minReadableChars` | 80 | Minimum readable README length in characters. |

## Template and renderer limits

The renderer lists accept `editorial-slides`, `html-tour`, `frame`, `ads-video`, or `remotion`. A prepared run still continues when its renderer is turned off.

| Key | Default | Meaning |
|---|---|---|
| `capabilities.enabledTemplates` | No restriction | When set, only these IDs can be used. |
| `capabilities.disabledTemplates` | None | Template IDs that are turned off. |
| `capabilities.enabledRenderers` | No restriction | When set, only these renderers can be used. |
| `capabilities.disabledRenderers` | None | Renderers that are turned off. |

## Generate content and choose a Gateway

| Key | Default | Meaning |
|---|---|---|
| `generation.maxPromptChars` | 12000 | Maximum prompt length in characters, also the highest allowed value. |
| `generation.repairAttempts` | 0 | Number of times to ask the AI to fix an invalid plan, from 0 to 2. Some templates have [their own minimum](../02-architecture/04-limits.md#plan-repair-attempts). |
| `ai.active` | `wrapper` | Profile in use. |
| `ai.strategy` | `fixed` | `fixed` always starts from the first item in `ai.order`. `round-robin` changes the starting item on each new run. |
| `ai.order` | `[<ai.active>]` | Profile order for failover. |
| `ai.failoverAllowlist` | 11 infrastructure/account error codes | Error codes that allow switching to the next profile immediately. |
| `ai.failoverAfterRepairExhausted` | `false` | When `true` and `invalid_plan` is allowlisted, switch to the next profile only after exhausting content repair rounds on the active profile. |
| `ai.maxFailovers` | Number of profiles minus 1 | Maximum number of switches in one run. |
| `ai.reconcile.busyRetries` | 0 | Number of retries when the Gateway is out of capacity. |
| `ai.reconcile.busyRetryDelayMs` | 100 | Wait time between two retries. |
| `ai.reconcile.lookupPollAttempts` | 3 | Number of lookups for the result of a submission with unknown outcome. |
| `ai.reconcile.lookupPollIntervalMs` | 50 | Wait time between two lookups. |
| `ai.reconcile.lookupTimeoutSeconds` | 5 | Maximum time for one lookup. |

The 11 default codes of `ai.failoverAllowlist` are `binary_missing`, `settings_missing`, `credential_missing`, `account_unavailable`, `disabled`, `not_authenticated`, `start_failed`, `provider_failed`, `usage_limit_exceeded`, `rate_limited`, and `empty_output`. Content-gate rejections (`invalid_plan`) repair on the active profile first instead of switching profiles on round 0. While the result of a submission is still `dispatch_unknown`, the kit does not switch profiles.

## Gateway profile

| Key | Default | Meaning |
|---|---|---|
| `ai.profiles.*.transport` | Required | `ai-cli-wrapper` or `chat-completions`. |
| `ai.profiles.*.baseUrl` | Required | Base URL of the Gateway, without credentials. |
| `ai.profiles.*.tokenEnv` | None | Name of the environment variable that holds the token. |
| `ai.profiles.*.stream` | `false` | Receive results over SSE. |
| `ai.profiles.*.timeoutSeconds` | 120 | Maximum wait time, up to 3600 seconds. |
| `ai.profiles.*.workspaceId` | Required with `ai-cli-wrapper` | Workspace on the Gateway. |
| `ai.profiles.*.provider` | Required with `ai-cli-wrapper` | `demo`, `codex`, `claude`, or `antigravity`. |
| `ai.profiles.*.agent` | None | Agent ID on the Gateway, used only with `ai-cli-wrapper`. |
| `ai.profiles.*.accountPolicy` | The Gateway's default account | `strategy` and `accountIds`, used only with `ai-cli-wrapper`. |
| `ai.profiles.*.model` | Required with `chat-completions` | Model name. `ai-cli-wrapper` profiles do not accept this key. |
| `ai.profiles.*.projectRef` | None | Project name sent to the Gateway, used only with `chat-completions`. |
| `ai.profiles.*.settleSeconds` | 45 | Silence time before ending the SSE stream, used only with `chat-completions`. |
| `ai.profiles.*.completeSettleSeconds` | 8 | Silence time when the content is already complete, used only with `chat-completions`. |

## Collect trend signals

These keys are the defaults when you use Voice Kit standalone. With `--trends-config`, `geo` and `adapters` come from that file. Set the YouTube API key with the [`CONTENTKIT_YOUTUBE_API_KEY` variable](02-environment.md); do not write it in this file.

| Key | Default | Meaning |
|---|---|---|
| `trends.adapters` | The 7 adapters without `dataforseo` | Adapters that run when `trends collect` has no `--trends-config`. |
| `trends.geo` | `VN` | 2-letter country code, used when there is no `--trends-config`. |
| `trends.validityHours` | `24` | Number of hours a `trends analyze` report stays valid. |
| `trends.research` | `preferred` | `preferred` makes `trends analyze` rerun without web search when the provider does not support it. `required` makes the command return an error. |
| `trends.recoveryPollSeconds` | `15` | Seconds between two times `trends analyze` asks again about a `research` attempt whose response was lost. The command keeps asking until the attempt ends or the profile's `timeoutSeconds` has passed, counted from submission. |
| `trends.dataforseo.maxRequestsPerRun` | `12` | API calls one `trends collect` may send to DataForSEO (`1..100`). |
| `trends.dataforseo.dailyBudgetUsd` | `1` | Spend in USD per Vietnam calendar day. `0` stops every call. |
| `trends.dataforseo.locationCode` | `2704` | DataForSEO location code; `2704` is Vietnam. |
| `trends.dataforseo.languageCode` | `vi` | DataForSEO language code. |

### DataForSEO

The `dataforseo` adapter costs money. It runs only when `adapters` lists it and the [two credential variables](02-environment.md) are set; `doctor` reports only whether they are set. The `trends.dataforseo` keys apply with and without `--trends-config`, and `--trends-config` does not change the location.

Each call is one `POST` to `https://api.dataforseo.com/v3/` with one task. Prices are for the Live method, read on 2027-01-01.

| Data | Endpoint | Keywords per call | Price in USD | Source of the price |
|---|---|---|---|---|
| Search volume | `keywords_data/google_ads/search_volume/live` | up to 1000 | 0.09 | [Google Ads pricing](https://dataforseo.com/pricing/keywords-data/google-ads) |
| Google Trends | `keywords_data/google_trends/explore/live` | up to 5 | 0.011 | [Google Trends pricing](https://dataforseo.com/pricing/keywords-data/google-trends) |
| YouTube results | `serp/youtube/organic/live/advanced` | 1 | 0.002 per 20 results | [YouTube SERP pricing](https://dataforseo.com/pricing/serp/youtube-serp-api) |

Location `2704` with `vi` is in the [DataForSEO Labs location list](https://cdn.dataforseo.com/v3/locations/locations_and_languages_dataforseo_labs_2026_11_02.csv). The lists of the Google Trends and Google Ads endpoints need a signed-in call and are not checked yet.

A collection with `k` keywords needs `1 + ceil(k / 5) + k` calls: 14 keywords need 18 calls and about 0.15 USD. With the default of 12 calls, the volume call and the trend calls come first and the YouTube searches that do not fit are left out with `dataforseo_budget_reached`.

The adapter counts the `cost` of each answer in `<data>/trends/dataforseo/spend-<yyyy-mm-dd>.json`. Before a call it adds the estimated price, so a lost answer stays counted and two processes cannot pass the limit together. Delete that file only to reset the count of that day.
