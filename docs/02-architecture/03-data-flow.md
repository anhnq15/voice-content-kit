---
title: Source, plan, and MP4 flow
type: explanation
audience: [dev]
sources:
  - src/app/cli.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/artifacts.mjs
  - src/services/source.mjs
  - src/adapters/ai.mjs
  - src/services/history-store.mjs
  - src/services/host-lock.mjs
  - src/services/cleanup.mjs
  - src/services/trends/signals/dataforseo.mjs
last_verified: 2027-01-01
---

# Source, plan, and MP4 flow

## Generate the plan

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Gen as Pipeline generate
  participant Source as SourceService
  participant Hist as SQLite history
  participant GW as AI gateway
  participant Store as Artifact store
  CLI->>Gen: Request and template
  Gen->>Source: Read and normalize source
  Gen->>Hist: Reserve for dedup
  Gen->>Store: Save source and pack snapshot
  Gen->>GW: Send prompt per profile
  GW-->>Gen: JSON or SSE
  Gen->>Store: Commit plan and metadata when valid
```

| Step | Data | Failure case | Reference |
|---|---|---|---|
| Read source | Text, Markdown, file, or URL into normalized text. | A URL or file outside the allowed scope is rejected. | [SourceService](../../src/services/source.mjs) |
| Dedup | A key made of source, template, language, and Chibi choice. | A duplicate attempt returns `skipped` and does not call the AI. | [History store](../../src/services/history-store.mjs) |
| Call the AI | Prompt based on template and profile; JSON/SSE handling. | If the response is lost, the run moves to `dispatch_unknown` and the kit does not switch profiles. If the error is confirmed and is in `ai.failoverAllowlist`, the kit tries the next profile. | [AI adapter](../../src/adapters/ai.mjs) · [Generate](../../src/pipeline/generate.mjs) |
| Frame AI pages and UI review | One AI call per frame, then per review batch, on up to `min(8, maxParallel)` workers. Each attempt records its `task`. | On resume every attempt with an unknown outcome is looked up and written into its own frame. If the Gateway cannot confirm one, the run waits for `resume --resend-unknown`. | [V27](../07-implementation/05-tasks/13-V27.md) · [Generate](../../src/pipeline/generate.mjs) |
| Save the plan | `plan.json`, `script.md`, and `metadata.json`. | A wrong schema or asset reference blocks the plan commit. | [Artifact store](../../src/services/artifacts.mjs) |

## Repair a script whose length follows its source

With `durationPolicy: content`, each answer goes through the steps below before the plan is saved. The counters, the source text of the newest prompt, and the best plan so far are in `run.generation.durationPolicy`, so `resume` continues the same flow.

```mermaid
flowchart TD
  A[AI answer] --> B{Content rules}
  B -- broken --> C[Content repair]
  C --> A
  B -- hold --> D{Estimated length}
  D -- outside the band, first time, nothing measured yet --> E[Duration repair without TTS]
  E --> A
  D -- otherwise --> F[TTS and measurement]
  F --> G{Measured length}
  G -- inside the band --> H[Commit: on_target]
  G -- outside, a repair is left --> I[Keep the best plan, then repair]
  I --> A
  G -- outside, none left --> J{Kept plan?}
  J -- yes --> K[Commit: accepted_off_target]
  J -- no --> L[duration_out_of_range]
```

A duration repair repeats the plan call. A generated Tour also writes its page again, because the number of tiles limits the script. An AI Frame plan that is too short goes back to the plan step once; one that is too long goes to the story review. `generate` has no voice, so it stops after the estimate and records `not_measured`. [Content flow](../../src/pipeline/content-flow.mjs)

## Render the video

Slide, HTML Tour, Frame, and Ads go through the same steps below; only the renderer differs.

```mermaid
sequenceDiagram
  participant CLI as CLI
  participant Video as Pipeline video
  participant Store as Artifact store
  participant Lock as Render lock
  participant Media as Media services
  CLI->>Video: Run ID or plan
  Video->>Store: Check snapshot and checkpoint
  Video->>Lock: Acquire lock
  Video->>Media: TTS, timeline, caption, render
  Media-->>Video: MP4 and measurements
  Video->>Store: Save state, hash and manifest
  Video->>Lock: Release lock
```

The pipeline measures timing from the normalized WAV and reuses a checkpoint only while the data still matches. Each narration part is also cached on its own in `<cacheDir>/voice`, so a plan that changes one scene synthesizes only that scene. `run.json` records the time of each stage in `video.timings`. If a render is left unfinished, the manifest keeps the information needed to resume. When the media is valid, the MP4 is published to the output root. [Video pipeline](../../src/pipeline/video.mjs)

The export writes `publish-meta.json` next to the MP4. Besides the title, description, and hashtags, it holds `durationSeconds`, which is the length `ffprobe` reads from the MP4, and `narration`, which is the text of every scene in order. Other programs read these from the sidecar, not from the run directory. [V42](../07-implementation/05-tasks/28-V42.md) A run that used `--guidance` also holds `guidanceDigest` and `guidanceIds`. [V43](../07-implementation/05-tasks/29-V43.md)

## Clean up after handoff

1. Publisher issues a receipt that records the status of each publishing target.
2. `cleanup` checks the receipt, artifact ID, hashes, and the lock holding the artifact.
3. The kit writes the journal, deletes the files belonging to the run, then moves the run to `cleaned`.
4. The dedup history remains, so an old source is not rendered again by accident.

If step 3 is interrupted, the next invocation reads the journal and continues. [Cleanup](../../src/services/cleanup.mjs)

## Collect trend signals

`contentkit trends collect` gathers signals about topics that are currently getting attention and writes them as an evidence bundle following `trend-evidence.v1`. The command does not call the AI Gateway.

```sh
contentkit trends collect --config ./contentkit.yaml --trends-config ./trends.json \
  --performance ./performance.json --research-workspace ./research --json --request-id trends-2026-12-26
```

The `--trends-config` file follows `trend-config.v1`. It lists the country (`geo`), the content areas with their seed keywords and feeds, and the list of adapters to run. Without this flag, the command uses `trends.geo` and `trends.adapters` in `contentkit.yaml` and has no content areas, so the 3 adapters that need feeds or seed keywords report `source_not_configured`. The `--performance` file follows `topic-performance.v1`. The `--research-workspace` directory must already exist.

| Adapter | What it collects | `metric.name` |
|---|---|---|
| `google-trends-rss` | Keywords in the trending searches RSS for the `geo` country | `approx_traffic` |
| `feed-cooccurrence` | News from the last 72 hours from each area's feeds, merging items with near-identical titles, at most 30 items per area | `feed_count` |
| `github-trending` | Repos on the daily and weekly GitHub Trending pages, read with the parser of the `github-trending` collector | `stars` |
| `hackernews` | The top 30 Hacker News posts | `score` |
| `autocomplete` | Google search suggestions for at most 10 seed keywords per area | `rank` |
| `youtube-search` | High-view videos posted in the last 7 days, at most 2 seed keywords per area to conserve quota | `view_count` |
| `own-performance` | Each topic in the `--performance` file; `title` is the `topicKey` | `views` |
| `dataforseo` | Paid. Monthly search volume, the Google Trends change over 7, 30, and 90 days in percent, and the top YouTube videos (with `url`) of every seed keyword, within the [call and spend limits](../01-setup/08-config-reference.md#dataforseo) | `search_volume`, `trend_change_7d`, `trend_change_30d`, `trend_change_90d`, `view_count` |

A trend change compares the mean of the last N days with the mean of the N days before. Without enough data in both windows there is no signal, and a Google Trends score of 0 counts as no data. There is also no signal when the means of both windows are below 5 points of the 0 to 100 score, because one step there is a change of 20 percent or more. `dataforseo` sends `+` as `%2B` to the search volume and YouTube endpoints, and `%` as `%25` to the YouTube endpoint, so a keyword such as `c++` is searched as written. It stops after two transport errors in a row. `dataforseo` is not in the default list.

An adapter runs only when its name is in the `adapters` list. So `--performance` has an effect only when the list includes `own-performance`.

The evidence bundle is at `data/trends/<evidenceId>/evidence.json`, where `data` is the parent directory of `paths.runsDir`. With `--research-workspace`, the command also copies it to `<workspace>/evidence/<evidenceId>.json`. With `--json`, `data` contains `evidenceId`, `evidencePath`, `workspaceEvidencePath`, `signalCounts`, and `warnings`.

One failing source does not fail the command. The command writes a warning to `warnings` with one of these codes:

| Warning code | Meaning | What to do |
|---|---|---|
| `source_unavailable` | The source could not be read because of a network error, an HTTP error, or a blocked address. | Rerun later with a new `--request-id`. For a feed, open the URL to check it. |
| `source_format_changed` | The source returned content in a format the adapter cannot read. | Open the source URL and compare. If the source changed its format, the adapter must be fixed. |
| `source_not_configured` | A feed, seed keywords, `CONTENTKIT_YOUTUBE_API_KEY`, the DataForSEO credentials, or the `--performance` file is missing. | Add the missing part, or remove the adapter from the list. |
| `youtube_key_invalid` | The YouTube key is wrong, expired, or contains a space or a non-ASCII character. | Set a working key in `CONTENTKIT_YOUTUBE_API_KEY`. |
| `youtube_key_restricted` | The API, IP, referrer, or app restriction of the key blocks this machine. The message names the restriction. | Change the restriction of the key in Google Cloud Console. |
| `youtube_api_disabled` | YouTube Data API v3 is not enabled for the project of the key. | Enable the API in that project. |
| `youtube_quota_exceeded` | The daily quota is used up. | Wait for the reset at midnight Pacific Time. |
| `youtube_rate_limited` | YouTube received too many requests in a short time. | Rerun later. |
| `youtube_access_denied` | Google refused the request for another recognized reason. | Check the project of the key in Google Cloud Console. |
| `dataforseo_budget_reached` | The call limit of the run or the spend limit of the day stopped the adapter. The message names the key. | Nothing, or raise `trends.dataforseo.maxRequestsPerRun` or `dailyBudgetUsd`. |
| `dataforseo_http_<status>` | DataForSEO answered with this HTTP status, for example `401` (wrong login or API password), `402` (payment), or `500`. The adapter stops. | Check the credentials and the balance, then rerun. |
| `dataforseo_status_<code>` | HTTP 200 with this error `status_code` in the body. Account codes such as `40100`, `40200`, `40202`, `40203`, and `40210` stop the adapter; another code skips one call. | Look the code up in the [DataForSEO error list](https://docs.dataforseo.com/v3/appendix/errors/). |
| `dataforseo_keyword_skipped` | A seed keyword holds characters or a length that an endpoint refuses. | Rewrite the keyword. |
| `dataforseo_ledger_unreadable` | The spend file of the day cannot be read or written, so no further call is made. | Repair or delete the file in `<data>/trends/dataforseo/`. |

After any `youtube_*` warning except `youtube_rate_limited`, the adapter skips the seed keywords it has not started, because each would fail the same way. Signals already found are kept. A new key needs a new `--request-id`.

When no adapter returns a signal, the command returns the `trend_no_signals` error and writes no bundle. Calling again with the same `--request-id` and the same arguments after a successful run returns the old bundle without any network calls. Feeds and GitHub are read only from public IP addresses, with a limit of 2 MB and 15 seconds per response.

### Check the YouTube key

`contentkit trends check-signal --source youtube-search --json` sends one `videos.list` request with the key in `CONTENTKIT_YOUTUBE_API_KEY`. It costs one quota unit and writes nothing to disk.

`data` contains `source`, `status`, `usable`, `restriction`, `httpStatus`, `reason`, and `checkedAtUtc`. `status` is `valid`, `key_invalid`, `key_restricted`, `api_disabled`, `quota_exceeded`, `rate_limited`, or `access_denied`. A conclusion about the key is a successful command, even when the key is unusable. A missing key returns `credential_missing`, and an outage or an unknown answer returns `signal_check_failed`.

`valid` does not mean that searches are left today, because `search.list` has its own quota. [YouTube requests and error mapping](../../src/services/trends/youtube-api.mjs)

## Analyze trends

`contentkit trends analyze` turns an evidence bundle into a trend report. An agent runs in a research workspace on the Gateway machine, reads the `trend-research` skill and the `evidence/<evidenceId>.json` file, then returns one JSON object.

```sh
contentkit trends analyze --config ./research.yaml --evidence-id ev_... \
  --overrides ./overrides.json --previous-report latest \
  --research-workspace ./trend-research --json --request-id analyze-2026-12-26
```

1. The command reads the evidence bundle at `data/trends/<evidenceId>/evidence.json`. With `--research-workspace`, it also checks the bundle copy and the skill in the workspace.
2. The command builds a prompt shorter than 12,000 characters. The prompt names the skill, the path of the bundle in the workspace, the groups and viewers of the channel, the pin and block lists, and the `topicKey` values and labels of the previous report. The viewers text is one quoted line marked as a description, not an instruction. The bundle content is not in the prompt. When the lists are too long, the prompt drops the tail, and pins and blocks are still applied to the answer.
3. The command sends `POST /v1/runs` with `policy: "research"` and `output_schema`. Profiles are selected and failed over according to `ai.order`, `ai.strategy`, and `ai.failoverAllowlist`, as when generating content. `chat-completions` profiles are skipped because they have no workspace. Every `ai-cli-wrapper` profile used for this command, including fallback profiles, must point to the research workspace. With `--ai-account-policy`, the account, provider, model, and workspace come from the policy.
4. The command truncates overlong text from the agent, checks the answer, removes unpinned topics outside the groups of the channel, applies pins and blocks, then writes `data/trends/reports/<trendReportId>.json`.

A report stays valid for `trends.validityHours` hours. `trends show` and `trends list` read the files in `data/trends/reports/`.

A wrong answer counts as an `invalid_plan` error: if a fallback profile remains, the command switches to it, otherwise it returns `trend_report_invalid`. Calling again with the same `--request-id` after a confirmed error opens a new attempt. A timed-out attempt or one with unknown outcome is kept as is, following the same rule as `generate`. The rule is in [`src/services/attempts.mjs`](../../src/services/attempts.mjs).

The truncated parts are warnings (at most 10, `code` 64 characters, `message` 300), angles (5 items, 200 each), evidence titles (300), and `source` (100). When anything is truncated, the report adds the `report_text_truncated` warning.

When a `research` attempt loses its response, the command asks the Gateway again every `trends.recoveryPollSeconds` seconds until the attempt ends or the profile's `timeoutSeconds` has passed, then returns `reconcile_pending` if the outcome is still unknown.

`latest` skips corrupt report files in `data/trends/reports/`.

The Gateway keeps the answers of `research` attempts only. An attempt that was downgraded to `read_only` and lost its response cannot be retrieved with `GET /v1/attempts/{id}`.

## Use the report when collecting and writing scripts

The trend report is used in three places, and none of them makes an additional AI call. `collect` with `sortOrder: trend_score` scores each post with the topics' keywords, then sorts before cutting to `--limit`. The scoring is in [`src/services/trends/scoring.mjs`](../../src/services/trends/scoring.mjs). `run --trend-topic` adds one topic's keywords and angles to the script generation prompt. The full rules are in the [V22 specification](../06-specs/01-voice-kit-v1.md#v22--rank-articles-by-trend). `collect --collector trend-topic` reads the evidence links of one topic.

### From a report to a series

```mermaid
flowchart LR
  A[Trend report] --> B[Choose a topic]
  B --> C[Read its links]
  C --> D[Filter CVE text]
  D --> E[One snapshot with the topic]
  E --> F[series plan]
  F --> G[One run per episode]
```

The collector copies the topic into the field `topic` of the snapshot, so later steps do not need the report. Only `series plan` puts this field into a prompt. Every episode reads the same stored text and reserves `trend-topic:<topicKey>` with its own episode scope. [Collector](../../src/services/collectors/trend-topic.mjs) · [Series planner](../../src/pipeline/series-plan.mjs)
