---
title: Voice Content Kit V1 specification
type: reference
audience: [dev]
sources:
  - src/app/cli.mjs
  - src/contracts/tour-plan.v1.schema.json
  - src/services/cleanup.mjs
  - src/services/media/overlay-layout.mjs
last_verified: 2027-01-01
---

# Voice Content Kit V1 specification

The specification covers source collection, dedup, video rendering, and artifact lifecycle management. These parts are implemented, and the [status](../07-implementation/02-status.md) records the evidence for each task. [Slide acceptance](../07-implementation/07-milestones/03-m2-video.md) · [Legacy trial integration](../07-implementation/07-milestones/05-m4-legacy-integration.md) · [Integration specification](../../../content-studio-ui/docs/06-specs/01-system-v1.md)

## VCK-01. Sources and Lazy Reader

Each adapter returns items with `sourceKey`, the original URL, the final URL if any, the source type, `fetchedAt`, the read method, `sourceHash`, and the length. GitHub repos use `github:<owner>/<repo>` in lowercase. CVE items use the identifier ID, weekly digests use the issue ID + topic group, the weekly CVE digest uses `cve-weekly:<ISO week>`, the articles of a trend topic use `trend-topic:<topicKey>`, URL articles use the checked canonical URL. Keep queries that change the content. The snapshot carries the cited URLs and the fallback reason. Collecting and extracting HTML to text do not call AI.

V1 accepts file/text and URL/RSS. For URLs, use the existing HTTP reader, keep checking DNS/IP before connecting, pin the IP, check every redirect, and keep the timeout, byte, and redirect limits. An available RSS feed provides the snippet if HTTP lacks the article. When both lack usable content, return `needs_review` with the reason and skip the AI step. HTTP `401/403` or a page that requires login leads to RSS or review. Firecrawl is an opt-in choice, off by default, and keeps compatible configuration for old callers. Before changing the read order of a configuration that has Firecrawl enabled, add a compatibility fixture and publish a migration.

Optional Chromium is used only when a public page depends on JavaScript. Run it under a resource lock and a separate temporary context. A network-layer policy blocks access to loopback, LAN, Tailscale, and internal ranges. The browser may navigate only over HTTP(S); the conditions apply to re-resolution, redirects, workers, and subrequests. The browser uses a separate profile with minimal permissions and receives no Gateway credentials. Keep a shared budget for the whole read and close the context on cancel. Web text is put into the prompt as a source, after which the plan must pass the schema. The URL, fetch time, and source passage must be traceable when reviewing news or CVEs. [OWASP on SSRF](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html)

Collect per adapter after the MVP. GitHub Trending uses one source and applies its own template policy for Slide, HTML Tour, or Frame. `github-compare` puts two repositories into one source. `weekly`, `tech24`, `cve`, `cve-weekly`, and `trend-topic` keep their own rules for time filtering, origin, and item count. Items lacking source information go to `needs_review`; fixtures use offline snapshots.

## VCK-02. Dedup and AI recovery

Use SQLite outside the repo. By default, reserve by `(sourceKey, templateId, language)` before AI dispatch. The `source_only` policy has a workflow-specific scope if a schedule wants to lock duplicates across templates. The template version is recorded in the run; upgrading the version does not by itself create a new publication for the same dedup key. A file/text adapter with no other identity uses the hash of the normalized content as `sourceKey`. Release a reservation only when termination is confirmed and the policy allows trying a new run. A stage retry continues the old run. The `dispatch_unknown` state keeps the reservation until reconciliation or an operator decision. The deliberate rerender path keeps a link to the previous version and assigns a new ID when it creates a new run.

Voice Kit creates `attemptId` before sending to the Gateway. Errors allowed to fail over are configuration/provider errors before dispatch, or `provider_failed`, `empty_output`, `invalid_plan` that have clearly terminated and are in the allowlist; the number of attempts is limited by configuration. `busy` keeps the same attempt so the queue waits and retries after a not-accepted signal. Permission or schema errors stop so the configuration can be fixed. When the response is lost, interrupted, or times out without the Gateway confirming the outcome, record `dispatch_unknown`, block failover, and look it up by `attemptId`. If the Gateway confirms completion but no longer has a result to retrieve, hold the job for the operator to decide. `resume --resend-unknown` records a deliberate action, assigns a new attempt, and keeps the old history. Fixtures must simulate two providers, loss before and after `run.started`, the `busy` error, and clear terminal errors.

For tracked generation and series planning, Voice Kit sends `policy: "agent"` only if the profile matches `CONTENTKIT_AGENT_WORKSPACE` and a validated Gateway workspace timeout response includes `allowAgent: true`. An older or unreachable settings endpoint leaves the policy unset. Explicit `research` and `read_only` requests keep their original policy.

## VCK-03. Render and export

V1 prioritizes Slide via VieNeu, captions, and Remotion. Check the `reference`, `preset`, and `model-default` profiles against the installed capabilities. `narration-ref` uses reference audio kept outside Git. Ads uses `ads-default` with VieNeu `model-default` when the caller has not specified a profile, then pins the chosen profile for the run and later resumes. `doctor` reports dependencies per capability. The ref voice test on Linux CPU records the VieNeu version, media tools, and verified dependency versions, including `torch`/`torchaudio` if the encoder configuration needs them. Captions take timing from the final WAV and preserve the original `narration` text, while `buildVoice` normalizes speech text via `normalizeSpeechText` (`src/services/media/speech-normalize.mjs`, versioned in voice cache keys) before sending to VieNeu so dotted versions (`2.13.0` → `2 chấm 13 chấm 0`), version ranges (`6.0.0-8.4.3` → `6 chấm 0 chấm 0 đến 8 chấm 4 chấm 3`), slash-separated numeric versions (`xx/yy/zz` → `xx suyệt yy suyệt zz`), and hyphenated technical IDs (`CVE-2026-162744`, `GHSA-...`, kebab-case identifiers) are read cleanly without spoken hyphens ("gạch nối" (hyphen), "gạch ngang" (dash) or "dash"). Narration prompts also instruct the AI to summarize long version lists on screen instead of reciting them aloud. Use old fixtures to compare frames, audio, captions, assets, profiles, intro/outro rules, and cancel.

Studio uses the CLI V1 for `collect`, `run`, `render`, `status`, `resume`, `history`, and `cleanup`. `run` and `render` both support `--voice-profile` and keep the old parameters; if `--voice-ref` and `--voice-profile` are passed together, `--voice-ref` takes precedence for that run. Progress is available via stderr. The old version and the Node API are regression tested. New artifacts use the V1 manifest and sidecar, are published atomically, and store relative paths. The sidecar of a new export also holds the measured `durationSeconds` and the `narration` of each scene ([V42](../07-implementation/05-tasks/28-V42.md)). A pack adds layouts or assets according to a registered renderer. Slide uses `slide-plan/v1`. Static HTML Tour uses `tour-plan/v1` and checks that all HTML, CSS, images, and fonts are in the snapshot before starting Chromium. The legacy adapter keeps the full narration for captions and maps only the supported camera part. Ads uses `ads-plan/v1`; preflight checks the plan, images, and local fonts in the snapshot before running VieNeu or Chromium. Frame has its own specification and acceptance cases. [CLI and artifact specification](../../../content-studio-ui/docs/06-specs/01-system-v1.md) · [Ads guide](../01-setup/04-prepare-media.md#render-ads-and-the-ads-default-profile)

[Configure a pack and run HTML Tour](../01-setup/04-prepare-media.md#render-html-tour-from-a-snapshot) · [Tour plan contract](../../src/contracts/tour-plan.v1.schema.json)

Studio uses `inspect-content --run-id ID --json` to read the snapshot, committed plan, and capabilities. For Slide, `revise-draft --run-id ID --plan FILE --request-id ID` creates a child from a checked plan, and `regenerate-draft --run-id ID --request-id ID` generates a child from the parent's source and template. The parent keeps its content and artifact. `prepare-voice` creates the WAV and cues and keeps the current export. `preview-voice` checks the hash and returns a file reference to the Studio adapter on the server. Keep the same voice selection, FPS, and `--voice-revision` when rendering from the voice just prepared. [Version contract and V17 fixtures](../07-implementation/05-tasks/03-V17.md)

## VCK-04. Cleanup and retention

`contentkit cleanup --run-id <id> --receipt <path> [--dry-run]` checks the run, artifact, handoff status, and manifest. The command accepts the receipt via the internal path of `SYS-04` and checks that the file is inside the configured receipt root, the schema, the digest of the target set, and the artifact hash and ID. Write access to the receipt root belongs to the coordination service. Interactive processes and timers only read existing receipts when evaluating eligibility. Cleanup records the list of owned files, locks the run/artifact, and checks pins from preview, retry, handoff, and referencing inputs. Paths with symlinks resolved must be inside an allowed storage root. A repeated cleanup continues when a file is already gone and keeps the `cleaned` record together with dedup.

The timer considers only verified orphan runs with no remaining claims or references. The planned thresholds are 7 days for orphan runs and 14 days for unused WAV cache. User source files, browser profiles, voice sample files, and model cache are outside the cleanup area. Source snapshot/pipeline input directories belonging to a run can be cleaned when references drop to 0. Items awaiting approval or `uncertain` raise a storage warning if too old; keep the artifact or move it to an operator-confirmed storage location.

## Acceptance cases

| ID | Pass criteria |
|---|---|
| `VCK-A01` | Good HTTP, empty HTML, timeout, and 403 give the specified results; RSS without a snippet does not call a provider. The Chromium branch checks egress with its own fixture before being enabled. |
| `VCK-A02` | Two processes competing for the same dedup lock result in only one dispatch. The same repo with 2 templates gives results according to the schedule's policy. |
| `VCK-A03` | The 2-provider fixture records `dispatch_unknown` and keeps the call count at 1 if a lost response has not been reconciled. |
| `VCK-A04` | MP4, sidecar, and manifest match hashes. Voice ref and model-default run according to configuration, and `ffprobe` compares format and duration with the fixture. |
| `VCK-A05` | Cleanup dry-run writes no data. Cleanup continues after an interruption, does not delete shared inputs or pinned artifacts, and keeps dedup after completion. |

## V19 · Setup from Studio

The CLI validate-profile, profile-save, and preview-source take JSON via stdin and use --config, --request-id, and --json. The check command returns checks.tts, checks.aiConfigured, checks.captionsConfigured, checks.runPermission. An old or unreachable Gateway may return unknown. Distinguish it from denied and allowed. Do not treat a local check as proof that an AI call succeeds.

profile-save takes profileId, expectedRevision, and a patch for voiceProfile, engine, aiProfileId. The same requestId and content return the recorded revision. When running, pin --profile-id and --profile-revision. Versions are stored in studio-profiles.v1.json next to the runs directory and must be backed up together with the state. Do not downgrade the kit while there are jobs that require the profile version.

preview-source reads up to 10 items from a URL or RSS. Collector sources are resolved at collect. Research sources return only topic information in preview. collect --selected-source-stdin takes kind, value, itemId, and expectedDigest. When the data changes, source_changed forces a new selection. Do not use credentials in URLs. See the [V19 test cases](../../tests/v19-studio.test.mjs).

**V19 verification on 2026-12-22.** The studio-9ce13bd-fd43bbf-20261222T132535 package on anhnq-sv pins fd43bbf. Studio reports the voice configuration and the permission to run AI as ready. A trial restore of the schema 1 history DB was done in an isolated area, and the checksum matched. When status by requestId returns not_found, Studio keeps the job awaiting reconciliation. Still to be verified: switching real AI accounts and restoring media files, profiles, and DB together.

## V20 · Collect trend signals

`contentkit trends collect` runs the signal adapters and writes an evidence bundle following `trend-evidence.v1`. A failing adapter only produces a warning. The command returns `trend_no_signals` and writes no bundle when no adapter has signals. The same `--request-id` and the same parameters return the old bundle. The YouTube API key is read only from `CONTENTKIT_YOUTUBE_API_KEY` and does not appear in the bundle, logs, or a signal's `url`. The `dataforseo` adapter is paid, is not in the default list, reads its login and API password only from the environment, and stops at a call limit per run and a spend limit per Vietnam day. [Flow and limits](../02-architecture/03-data-flow.md#collect-trend-signals)

## V40 · Check the YouTube key

`contentkit trends check-signal --source youtube-search` tests the key with one request and returns `status`, `usable`, `restriction`, `httpStatus`, `reason`, and `checkedAtUtc`. An unusable key is still `ok: true`; no conclusion is `signal_check_failed`. Clients look for `supportsSignalCheck: true` in `ai-profiles`. `trends collect` reports the same conclusions as `youtube_*` warnings. [Statuses and warning codes](../02-architecture/03-data-flow.md#collect-trend-signals)

## V21 · Analyze trends

`contentkit trends analyze --evidence-id <id>` sends the evidence bundle to the research agent through the AI Gateway and writes a report following `trend-report.v1`. The command also accepts `--overrides <file>` following `trend-overrides.v1`, `--previous-report <id|latest>`, and `--ai-account-policy <json>` in the same format as `generate` and `run`. `data` contains `trendReportId`, `digest`, `validUntilUtc`, `researchMode`, `topicCount`, and `warnings`. `digest` is the SHA-256 of the written report file.

| Command | `data` |
|---|---|
| `trends show (--id <id> \| --latest)` | The whole `trend-report.v1` report. |
| `trends list [--limit <n>]` | `items[]` with `trendReportId`, `generatedAtUtc`, `validUntilUtc`, `provider`, `researchMode`, `topicCount`. The 20 newest reports by default. |
| `trends install-skill --workspace <path>` | `paths[]` of the two copies and the `digest` of the skill. |

Rules of `analyze`:

- The answer must be exactly one JSON object, or a single code block that makes up the whole answer.
- Voice Kit itself writes `trendReportId`, `topicId`, `generatedAtUtc`, `validUntilUtc`, `provider`, and `pinned`. For `signal` evidence, `source` and `url` are taken from the evidence bundle.
- The report is rejected with `trend_report_invalid` when the schema is wrong, `evidenceId` is wrong, `topicGroup` is duplicated, there is a `ref` not in the bundle, there is a `topicKey` whose domain differs from that of the group containing it, `warnings` is not an array, there is a link that does not start with `http://` or `https://`, or the agent itself declares `operator` evidence. No file is written in that case.
- Blocked topics are removed. Missing pinned topics are added with `pinned: true` (`topicKey` is built from the keyword by writing `+` as `-plus`, `#` as `-sharp`, and a leading `.` of a word as `dot-`), `score: 0`, and `origin: "operator"` evidence. A topic that is both pinned and blocked is removed. A topic with only `agent_web` evidence gets `confidence: "low"`.
- With `trends.research: preferred` and a `research_unsupported` error, the command calls once more with `policy: "read_only"` and records `researchMode: "evidence_only"` and the `research_downgraded` warning. With `required`, the command returns `trend_research_unsupported`. A `research_not_allowed` error always becomes `trend_research_not_allowed` and is not retried.
- Pinning more than 15 topics in one domain returns `invalid_arguments` before the Gateway is called.
- The same `--request-id` and the same parameters return the old report. The previous report is fixed at the first call, so a repeated call sends the same prompt.
- When the response is lost, the command reads `GET /v1/attempts/{id}`. If the run has not finished, the command returns `reconcile_pending`, and a later call with the same `--request-id` gets the result of that run.
- When the run times out, fails without confirmation, or is in an unclear state, calling again with the same `--request-id` does not open a new run. To run again, use a different `--request-id`.
- The Gateway keeps only the answers of `research` runs. When the command has been downgraded to `read_only` and the response is lost, it cannot be retrieved: the command returns `completed_payload_missing`, and the next call opens a new run.

## V22 · Rank articles by trend

`contentkit collect` can rank articles by a trend report when `sortOrder` is `trend_score`. Set this value with the `--sort-order trend_score` flag or the `sortOrder` key in `--collector-config`. Only `tech24` and `weekly` accept `trend_score`. The `cve`, `cve-weekly`, `github-trending`, and `github-compare` collectors return `invalid_arguments` with the message `Unsupported sortOrder: trend_score`.

| `collect` flag | Meaning |
|---|---|
| `--trend-report <id\|latest>` | The report used for scoring, `latest` by default. |
| `--overrides <file>` | Pin and block lists following `trend-overrides.v1`. This file replaces the pin state saved in the report. |

These two flags can be used only together with `trend_score`; otherwise the command returns `invalid_arguments`.

Scoring rules:

- The command does not call AI. Keywords and article titles and summaries are normalized to Unicode NFC and lowercased. A keyword matches when it stands whole between two word boundaries, so `AI` does not match `said` and `chip` does not match `chips`. Vietnamese diacritics are kept when comparing.
- A `+` or `#` immediately after a word, and a `.` at the start of a word, are part of the word. What follows those characters is a different word, so `C++` matches `C++26`. Therefore `C++`, `C#`, `F#`, and `.NET` are not read as `c`, `f`, or `net`. The keyword `.NET` does not match `ASP.NET`, so to catch both, the topic needs the additional keyword `ASP.NET`.
- Acronym keywords of 2 or 3 uppercase letters, such as `AI`, `VR`, `GPU`, are compared case-sensitively, so `AI` does not match the word "ai" ("who") in "ai cũng biết" ("everyone knows"). When an article is scored, any other topic keyword of one word that starts with a capital letter matches only a word that starts with one too: `Sift` does not match "sift through", and `NVIDIA` matches `Nvidia`. All other keywords, including lowercase `ai`, `.NET`, and keywords of several words, are case-insensitive. Keywords in the pin and block files of `collect` and `trends analyze` follow only the acronym rule, so an operator who types `Sift` also reaches topics that write `sift`.
- An article's score is the highest score among the topics it matches. Articles matching a pinned topic come first, then other matching articles by descending score, then articles that match nothing. Articles with equal scores are ordered by publication date, descending.
- An article that matches only blocked topics is scored like a non-matching article.
- Ranking happens before the cut by `--limit`.
- If the report is not found, or its `validUntilUtc` is before the collect's `--now` time, the command sorts by `published_desc`, returns `data.warnings: [{"code": "trend_report_stale"}]`, and still succeeds.

A `tech24` snapshot has `provenance.trend` with `trendReportId`, `reportDigest`, `score`, `matchedTopicKeys` (highest score first), and `matchedKeywords`. A `weekly` snapshot combines several articles, so each element in `provenance.items` has its own `trend`, while `provenance.trend` merges the topics of the whole digest. The `trend` part is not put into the prompt. The digests of the report and of the pin and block file are part of the idempotency payload, so if the same `--request-id` is used after the report has changed, the command returns a conflict error.

`tech24`, `weekly`, and `cve` accept `--only-new`, which requires `--template ID` (without it they return `invalid_arguments`), and add `--chibi`, `--workflow-scope`, `--dedup-policy` when needed, like the `github-trending` collector. Already reserved articles and CVEs are skipped during collection, recorded in `dropped` with the reason `already_used`, and the next one is taken instead. Without `--only-new`, the command does not read the history. For `cve`, the key checked is the normalized CVE ID. The check runs after duplicate CVEs are merged and before `--limit` is applied.

A `weekly` digest is reserved by `weekly:<period>:<group>`, not by the URL of each article. So `--only-new` with `weekly` only skips articles already used by a `url` or `tech24` run. Articles that were in a previous weekly digest are not skipped.

When `ai-profiles` returns `supportsContentDuration: true`, the kit accepts `durationPolicy` (`fixed` or `content`) in `--video-settings` of `run`, `generate`, `render`, and `prepare-voice`, and `--duration-policy fixed|content` in `collect` and `series plan`. A missing switch means `fixed`. `content` with `contentMode: long`, or another value, returns `invalid_video_settings`; another value of the flag returns `invalid_arguments`. Only `content` joins the idempotency payload of `collect` and `series plan`. The policy recorded in a run wins over the settings of a later `render` or `resume`.

With `content`, a plan has `contentPoints` (1 to 10 items with `id`, `claim`, and `evidence`; a topic has no `evidence`), and its scenes have `pointIds`. Tour and Frame scenes also have `role`. An older kit rejects such plans. Results of commands that return a run have `data.durationPolicy`:

| Field | Meaning |
|---|---|
| `policy` | `fixed` or `content`. Absent when the switch was not given. A `fixed` run has no other field. |
| `sourceType`, `units` | `topic`, `digest`, `repo`, `cve`, or `article`, and the facts in the source text sent to AI. `units` is `null` for a topic. |
| `maxPoints`, `points`, `coverage` | The most points allowed, the points of the plan, and their ratio. |
| `evidence` | `verified`, or `unverified` for a topic, an edited draft, or an exempt template. |
| `targetSpeechSeconds`, `estimatedSpeechSeconds` | Seconds of narration the points ask for, and the estimate from the syllables the voice will read. |
| `speechSeconds`, `outroSeconds`, `totalSeconds` | Measured lengths, `null` until measured. |
| `repairs` | `estimated`, `measured`, and `replans`. |
| `outcome` | `on_target`, `accepted_off_target`, `not_measured`, or `not_applicable`. Absent while the run has no plan. |

`collect --duration-policy content` adds `contentUnits` to every item and snapshot. An item that would be `ready` with fewer than 3 facts becomes `needs_review` with `provenance.reasonCode: insufficient_content`. `series plan --duration-policy content` asks for 3 to 8 key points per episode and sets each `targetSeconds` to `12 + 13 × max(3, keyPoints)`. [Length limits](../02-architecture/04-limits.md#video-length)

When `ai-profiles` returns `supportsTrendFocus: true`, Studio can add `--trend-focus` to a trend run. Accepted values are `hook` (lead with impact), `example` (show a practical example), `discussion` (end with a question), and `follow_up` (develop a new angle). The CLI rejects arbitrary text and requires the report and topic flags. The focus contributes to request identity and the instruction is saved in the run's existing trend guidance. No channel identifiers or metrics enter the script prompt.

`contentkit run` accepts `--trend-report <id|latest>` together with `--trend-topic <topicKey>`, for example `--trend-report latest --trend-topic ai/open-model`. The topic's keywords and angle are put into the editorial guidance part of the prompt and saved with the run so `resume` can reuse them. The two flags must be used together. When the topic is not in the report, `run` runs without guidance and returns the `trend_topic_not_found` warning. When the report has expired, `run` still uses the specified topic and also returns `trend_report_stale`. `run` warnings are in `data.warnings` of every successful result, including `rendered`, and are returned again when calling again with the same `--request-id` or when reading with `status` or `resume`. `collect` warnings are returned again when calling again with the same `--request-id`. Frame AI supports script guidance. Auto-generated Tour takes it only in the narration writing step, not in the page generation step. With those templates, `run` still runs and returns the `trend_topic_unsupported_template` warning.

## V43 · Approved editorial guidance

When `ai-profiles` returns `supportsGuidance: true`, `run`, `generate` and `trends analyze` accept `--guidance <file>`, a file that follows `editorial-guidance.v1`.

- `run` and `generate` use the items of the stages `script` and `meta`; `trends analyze` uses `topic_selection`. The items go into one block headed `Chỉ dẫn biên tập đã duyệt` (Approved editorial guidance), one line each, after the trend guidance. A Frame AI run puts the block in the plan and narrative review prompts.
- The block is editorial text. Its heading says that the rules of the template win, and the plan check and repair rounds are unchanged.
- The texts of one command add up to at most 1,200 characters. The rest is left out with the warning `guidance_truncated`.
- A generated Tour takes the block in the narration step and not in the page step, and returns `guidance_unsupported_template`.
- A bad file returns `invalid_argument` before a request ID is reserved. The file digest is part of the request: the same `--request-id` with another file returns `request_conflict`.
- The run pins the block. `resume`, `render`, `regenerate-draft` and `revise-draft` use the pinned one. `series plan` takes no flag; each episode takes it through its own `run`.
- A run that used the guidance returns `guidanceDigest` (SHA-256 of the file) and `guidanceIds` in its result and in `publish-meta.json`. A file without an item for the command adds neither. [V43](../07-implementation/05-tasks/29-V43.md)

## V30 · Content profile and template recommendation

When `ai-profiles` returns `supportsTemplateRecommend: true`, items of `collect` have a `profile`, `templates list --details` returns `bestFor` for every template, and the command `templates recommend` exists. An older kit answers the command with `invalid_arguments`.

`profile` is `{ version, kinds, signals }`. `kinds` holds 1 to 4 values, the best fit first. The rules use neither AI nor the network. The snapshot stores the profile next to `text`, outside `provenance`, so it never enters a prompt. Treat the field as optional: a snapshot collected before this version has none.

```sh
contentkit templates recommend --snapshot-id ID --candidates a@1.0.0,b@1.0.0 \
  [--angle KIND] [--recent a@1.0.0,b@1.0.0] \
  [--styles ID,ID] [--recent-styles ID,ID] [--config PATH] [--json] [--request-id ID]
```

| Flag | Rule |
|---|---|
| `--candidates` | 1 to 20 unique `ID@VERSION` values, separated by commas |
| `--recent` | 0 to 10 `ID@VERSION` values, newest first. Repeats are allowed; only the first 3 places count, and the version is ignored. |
| `--angle` | One of the ten kinds. It moves to the front when the profile holds it; otherwise it is ignored and `angle.applied` is `false`. |
| `--styles`, `--recent-styles` | See [V38](#v38--style-suggestions-and-previews). |

The command only reads, so repeating a `--request-id` is safe. It removes the candidates that cannot render the snapshot and lists them in `rejected` with a `reason`:

| `reason` | Meaning |
|---|---|
| `template_not_installed`, `template_disabled`, `renderer_unavailable`, `renderer_disabled`, `capability_unavailable` | The template cannot make a video with this configuration. |
| `source_kind_unsupported` | The template does not accept the kind of the snapshot. |
| `repository_required` | The template presents a repository, and the source is not one. `run` still accepts such a pair. |
| `trending_unsupported` | The template does not support GitHub Trending. |
| `readme_too_short` | The README has too little text for this template. |

The rest are ordered by `score`. A template gets 100, 60, 40, or 20 points (`match`) when its `bestFor` holds the first, second, third, or fourth kind, and 0 without a match. It loses 30, 20, and 10 points (`penalty`) for the places 1, 2, and 3 of `--recent` that hold it. A match never scores below 1. Equal scores follow a hash of the source key and the template ID, so the order of `--candidates` has no effect.

```json
{
  "snapshotId": "snap-v30-cve",
  "profile": { "version": 1, "kinds": ["cve-alert"], "signals": { "sourceType": "cve", "contentUnits": 6, "words": 64, "items": 1, "numbers": 0, "hasInstallCommand": false, "hasRunCommand": false, "severity": "CRITICAL", "cvssScore": 9.8, "knownExploited": true } },
  "profileSource": "snapshot",
  "angle": null,
  "recommended": "frame-glitch-title@1.0.0",
  "candidates": [
    { "template": "frame-glitch-title@1.0.0", "rank": 1, "score": 100, "match": 100, "penalty": 0, "matchedKind": "cve-alert", "settings": {} }
  ],
  "rejected": [{ "template": "repo-card@1.1.0", "reason": "repository_required" }]
}
```

`profileSource` is `computed` when the stored profile is missing, damaged, or of another version; the file is not changed. `settings` suggests keys for `--video-settings`. Today that is `mixedProfile` for `slide-mixed-a`: `cli` for `repo-howto`, and `news` for `news-data`, `cve-digest`, and `weekly-digest`. Since V38 it also has `styleId`.

When every candidate is rejected, the command succeeds with `recommended: null` and `candidates: []`. A bad flag returns `invalid_arguments` with exit code 2. `snapshot_not_found`, `snapshot_corrupt`, and `snapshot_needs_review` return exit code 3, as in `run`.

**Extension rule.** Ignore unknown keys in `data`, in each candidate, and in `settings`, and apply only the settings you know. New signals can appear without a new `version`; `version` rises when a rule changes the kinds of an existing snapshot.

## V31 · Weekly digests

`ai-profiles` returns `supportsWeeklyDigest: true` when `collect` has the `cve-weekly` collector, `--period auto`, `--timezone`, and `maxItems` for a feed. An older kit takes `auto` as a literal period name, so check the flag first.

- **Period.** `--period auto` requires `--now`. The window is the 7 × 24 hours before it. `periodId` is the ISO week, in `--timezone`, of the day 84 hours before `--now`. It cannot be combined with `--window-start`, `--window-end`, or `--window-hours`.
- **Source keys.** `cve-weekly:2026-w53`, and `weekly:2026-w53:ai` for `weekly --topic-group ai`. Keys are lower case.
- **`--only-new`.** With `--period auto`, and always for `cve-weekly`, only the key of the digest is checked, before any request. A used key gives `items: []` and `dropped: [{ "reason": "already_used", "sourceKey": "…" }]` with exit code 0. With an explicit `--period`, `weekly` still skips used articles.
- **`cve-weekly` result.** `periodId`, `window` with `referenceTimeUtc`, `windowStartUtc`, `windowEndUtc`, `kevStartUtc`, and `kevEndUtc`, one item, `dropped`, and `droppedCounts`. `provenance.leadSourceKeys` holds the first three CVE IDs in rank order, which are the source keys of the `cve` collector. `provenance.stats` has `received`, `eligible`, and `needsReview`. The kit reserves nothing for these CVEs.
- **Too few CVEs.** The snapshot is `needs_review` with `no_items_in_window` for none and `insufficient_content` for one or two.
- **`droppedCounts`.** `weekly` and `cve-weekly` return at most 100 `dropped` entries and count all of them by reason. When the record of a request would be over 64,000 bytes, any collector also shortens `dropped`, then the error texts and the entries of `sourceOutcomes`. `sourceOutcomesOmitted` gives the number of entries left out. The first answer and a repeated request are equal.
- **Prompt.** A digest that does not fit gets the same space for each item. Its provenance in the prompt has only the collector, period, topic group, window, and fetch time.

## V32 · Repository comparison and install guides

`ai-profiles` returns `supportsGithubCompare: true` when `collect` has the `github-compare` collector, and `supportsRepoHowto: true` when it has `--angle`. An older kit answers both with `invalid_arguments`.

- **Stars gained.** `provenance.repo` of a Trending snapshot has `starsGained` (integer) and `starsWindow` (`daily`, `weekly`, or `monthly`) when the page shows them. Otherwise both are absent.
- **Pair key.** `github-compare:<a>+<b>`, where both are `owner/repo` in lower case and `a` sorts first. `a` is side A everywhere. `run` reserves only this key.
- **`github-compare` result.** One item of the kind `text`, `dropped`, and `warnings`. `provenance` of the item has `sharedTopics`, `pairScore`, `pairReason` (`shared_topic` or `contrast`), `contrasts` (`underdog`, `newcomer`, `close_race`, `language`), and `repos` with the facts of side A and side B. `--limit` may only be 1, and the default windows are `weekly,daily`.
- **No pair.** `items: []` with exit code 0. `provenance` of the result has `candidates`, `pairs`, and `shortfall.reason`: `no_pair`, `all_pairs_used`, `readme_insufficient`, or `repo_facts_unavailable`. Only `all_pairs_used` means used up. `dropped` has the reasons `already_used` and `readme_insufficient`.
- **Warnings.** `github_rate_limited`, and `github_repo_unavailable` with the `sourceKey` of the repository.
- **Plan checks.** The first two scenes and the last scene name both repositories, each one is named in at least 2 body scenes, and every line of a code scene is in the source. A broken rule is repaired like a broken schema, at least twice, and then the run fails with `invalid_plan`.

`--angle repo-howto` works only with `github-trending` and needs `--workflow-scope` other than `default`. `--recent-days` takes 0 to 90 and defaults to 7.

- **Snapshot.** It has the top-level field `angle: "repo-howto"`. `run`, `resume`, and draft edits read the angle from there, so they have no flag for it. The source key stays `github:<owner>/<repo>`.
- **Commands.** The README must have an install and a run command, in one shell block or in separate ones, and at least one install command that fits a code line of 120 characters.
- **7-day rule.** A repository is skipped when a run in another scope was created in the last `--recent-days` × 24 hours and has an artifact or the status `reserved`, `prepared`, `dispatching`, or `dispatch_unknown`.
- **Result.** `provenance` has `recentlyUsedCount` and `angleMismatchCount` when they are not 0. With no item left, `shortfall.reason` is `no_angle_match`, unless every repository was already reserved in the scope.
- **Plan check.** In a Slide plan, the first install command comes before the first run command.

## V33 · A series from a trend topic

`ai-profiles` returns `supportsTrendTopicSeries: true` when `collect` has the `trend-topic` collector with `--exclude-topics` and `series plan` reads the topic of its snapshot. An older kit answers the collector with `invalid_arguments`.

`ai-profiles` returns `supportsTrendTopicGroups: true` when `--topic-group` of this collector takes several groups, and `trends analyze` takes `--topic-group` and `--audience`. An older kit answers all three with `invalid_arguments`.

- **Flags.** `--trend-topic <topicKey|auto>` is required. `--trend-report` defaults to `latest`. `--topic-group` and `--exclude-topics` (1 to 50 keys) work only with `auto`, and `--recent-days` (0 to 90, default 30) only with `--only-new`. Flags for feeds, periods, windows, and sorting return `invalid_arguments`.
- **Groups.** `--topic-group` takes one group or several separated by commas, without spaces. Several groups share one ranking: pinned topics first, then the higher score. The order and repeats do not matter for idempotency. One group gives the same payload as before.
- **Source key.** `trend-topic:<topicKey>`, without a date. With `--only-new`, a topic is used when it has a video or an open run in the scope within `--recent-days`. Reservations are not checked.
- **Result.** `topic` with `topicKey`, `topicGroup`, `label`, and `trendReportId`, one item of the kind `text`, `dropped`, and `warnings`. `provenance.links[]` has `url`, `status` (`used` or `rejected`), and `reason`. Links that were not needed are not listed.
- **No topic.** `topic: null`, `items: []`, exit code 0, and `reason`: `no_topic`, `all_topics_used`, `all_topics_excluded`, or `trend_report_stale`. Each `dropped` entry has one of `excluded`, `already_used`, and `insufficient_links`.
- **Too few articles.** A named topic with fewer than 2 articles from 2 hosts gives a `needs_review` snapshot with `insufficient_content`. `auto` takes the next topic instead.
- **Errors.** A report that does not exist, or that lacks the named topic, returns `not_found`.
- **CVE text.** Links to CVE records are read from the NVD API. Articles pass the filter for exploitation instructions when the group is `security` or when they name a CVE. The label, summary, keywords, and angles of the topic pass it in the same cases, and also when one of them, or the address or title of a link, names a CVE. `provenance.defensiveOnly` is then `true`.
- **Snapshot.** The top-level field `topic` adds `keywords`, `summary`, `suggestedAngles`, and `reportDigest`. Only `series plan` puts it into a prompt. The snapshot counts as an article, with the kinds `news-explainer` and, with 3 figures or more, `news-data`.
- **Idempotency.** The payload holds the flags as given, so `latest` does not conflict after a newer report. Excluded keys are sorted and repeats removed.

`series plan` needs no new flag. For a snapshot with `topic`, the prompt has a topic block of at most 1,500 characters, and the plan has at most `min(maxEpisodes, max(1, floor(facts / 4)))` episodes, counted on the source text of the prompt. A longer answer is repaired. The stored `maxEpisodes` stays the requested value. Digests and topics share the 9,000 source characters equally between their items. [How to make a series from a topic](../04-operations/04-trend-reports.md#make-a-series-from-a-topic)

## GitHub Trending with an uploaded Chibi profile

For a video using an uploaded profile, pass the same JSON file to collection and rendering. Use `collect --collector github-trending --only-new --template repo-tour --chibi true --chibi-profile ./profile.json` with the same workflow scope and dedup policy as the run. The profile hash participates in the reservation lookup. A held source is skipped before fetching its README. Draft generation omits the file.

## V41 · Caption and logo position of Frame templates

`run`, `render --plan` and `render --run-id` accept `overlayLayout` in `--video-settings` when `ai-profiles` returns `supportsOverlayLayout: true`:

```json
{ "overlayLayout": {
  "caption": { "anchor": "top", "y": 1500, "x": 130, "width": 820 },
  "logo": { "x": 840, "y": 1700 }
} }
```

| Field | Range | Meaning |
|---|---|---|
| `caption.anchor` | `top` or `bottom` | The edge that stays in place when the text has one or two lines. |
| `caption.y` | 0–1920 | That edge, measured from the top of the 1080×1920 frame in both cases. |
| `caption.x`, `caption.width` | 0–480, 600–1080 | The horizontal area. `x + width` is at most 1080. Below 800 px a caption page holds 6 words and 32 characters instead of 8 and 42. |
| `logo.x`, `logo.y` | 0–900, 0–1740 | Top left corner of the 180 px logo. |

Both parts are optional, and a given part needs all its fields. The value belongs to the Chibi mode of that run, so the caller keeps one value per mode. A part equal to the default is dropped. The rest is pinned in `video.settings.overlayLayout`: `resume` uses it, `render --run-id` keeps it when the field is missing, replaces it with a new value, and clears it with `{}`. A new position renders again without AI or synthesis.

A wrong shape or a position the template cannot take returns `overlay_layout_invalid` (exit code 2) before the Gateway is called and before the request ID is reserved. `details` holds `field` for a wrong shape, otherwise `template`, `chibi` and `violations`. [Video layout](../02-architecture/05-video-layout.md#caption-and-logo-position-of-frame-templates) explains the checks.

| Violation | Condition |
|---|---|
| `caption_outside_frame` | The reserved 152 px caption box leaves the frame. |
| `caption_overlaps_logo` | The caption box meets the logo and at least one of them is custom. |
| `caption_overlaps_presenter`, `logo_overlaps_presenter` | A custom element meets a Chibi with a fixed place. |
| `template_unsupported` | The template is not a 9:16 Frame template. |

Warnings never stop a run: `caption_over_content`, `logo_over_content`, `outside_safe_area` (with `platforms`), `logo_not_drawn` (the template has no logo, so the value is ignored), the presenter codes on `frame-ads-chibi`, and any overlap of two defaults.

A run with a custom position returns `data.overlayLayout` from `run`, `render`, `resume` and `status`: the resolved `caption` and `logo`, each with `source` (`custom` or `default`), and `warnings` as a list of codes. `logo` is `null` when none is drawn. Other runs have no such field. When only a logo was sent and the template draws none, `data.warnings` has `{"code": "logo_not_drawn"}`.

`templates check-layout --template ID [--chibi true|false] --overlay-layout JSON` checks a value without a run. It succeeds also when the position is refused: `data` holds `templateId`, `chibi`, `valid`, the resolved `overlayLayout` (`null` for an unsupported template), `violations` and `warnings`. Without `--chibi` it uses the default mode. A logo place on a template without a logo of its own is checked as if one were drawn. `--brand-logo auto` checks a run whose brand profile has a logo: without a custom place the kit chooses one (`source: "auto"`). `--brand-logo none` checks a run whose profile hides the logo.

Each 9:16 Frame entry of `templates list --details` has `overlayLayout` with the frame, caption, logo and safe area sizes, and one entry in `modes` per supported Chibi mode: the default caption and logo, the presenter boxes (`fixed: false` when a page picks one of them), `contentBottom` (`null` when unknown) and the warnings of the default. `logo.present` says whether the template has a logo of its own, `logo.editable` whether a logo place can be used, and `logo.auto` is the automatic place of a profile's logo (`null` when the template takes none).

## V34 · Brand profile and end video

When `ai-profiles` returns `supportsBrandProfile: true`, `run`, `generate` and `render` accept two independent flags, and `brand check` exists:

| Flag | Value |
|---|---|
| `--brand-profile DIR` | A directory with `brand.json` and its files. [Prepare media](../01-setup/04-prepare-media.md#channel-logo-label-hashtags-and-end-video) lists the fields and limits. |
| `--outro PATH\|none` | One MP4 file, or no end video for this run. It wins over the profile. Use `./none` for a file with that name. |

- **Label:** `videoSettings.brandLabel`, then the profile, then the template. An empty `brandLabel` counts as missing when the profile has a label.
- **Hashtags:** a generated plan gets the profile's hashtags first. `#devnguoilao` and `#anhnq41` from the prompts are removed, repeats are dropped without case sensitivity, and at most 30 stay. Ad templates, `render --plan` and edited drafts are not rewritten.
- **Support:** each video template of `templates list --details` has `brand: { logo, label, outro }`. A template that takes nothing renders as usual with the warning `brand_not_applied`. A plan with `outro.enabled: false` gets no outro.

`brand check (--profile DIR | [--logo PATH] [--outro PATH] [--background PATH])` returns the facts of the given files and `warnings` (`logo_not_square`), with `hash`, `label` and `hashtags` for a profile. Bad files return `brand_profile_invalid` (exit code 2) here and in the three commands, before any AI call and before the request ID is reserved. `details.problems` lists all of them. `reason` is `missing`, `unsafe_path`, `manifest`, `unreadable`, `too_large`, `format`, `animated`, `dimensions`, `ratio`, `rotated`, `codec`, `duration`, `frame_rate`, `streams` or `audio_codec`.

The files are copied to `references/` of the run and recorded in `generation.brand`. `resume`, `render --run-id`, `revise-draft` and `regenerate-draft` use these copies, and a changed copy stops the run. `render --run-id` with a brand whose hash differs returns `brand_profile_conflict` (exit code 3). Both flags are part of the request payload, as absolute paths. They are not part of the dedup key.

A run with a brand returns `data.brand` from `run`, `generate`, `render`, `resume` and `status`:

```json
{ "brand": { "hash": "5f0c…", "label": "@anhnq41",
  "logo": { "x": 840, "y": 1736, "source": "auto" },
  "outro": { "source": "file", "seconds": 2.633, "hasAudio": true },
  "warnings": [] } }
```

`logo` is `null` when none is drawn, and its `source` is `auto`, `custom` or `default`. `outro.source` is `file`, `template` or `none`; `none` has no other fields. `logo` and `outro` are absent until a video exists.

The outro counts toward the total length. With `durationPolicy: content` the estimate before the voice step already counts it, so a 10-second outro leaves 106.5 to 170 seconds of narration for ten points.

## V35 · Visual styles

A visual style is one file of colors, fonts, shapes and motion. When `ai-profiles` returns `supportsVisualStyles: true`, `--video-settings` accepts `styleId`, `styles list` exists, and `templates list --details` has `styleSurface`.

`styles list [--config PATH] [--json] [--request-id ID]` returns `data.styles`, with `classic` first and the rest sorted by ID:

```json
{ "styles": [ { "id": "classic", "title": "Cổ điển", "description": "Nền tối, nhấn cam. Phong cách mặc định của kênh.",
  "mode": "dark", "bestFor": [], "fonts": { "heading": "Be Vietnam Pro", "body": "Be Vietnam Pro" },
  "colors": { "background": "#080B16", "surface": "#191E34", "text": "#FFFFFF", "muted": "#A0AEC0", "accent": "#FF7A2F", "accent2": "#2DD4BF" } } ] }
```

`run`, `generate`, `render --plan` and `render --run-id` read `styleId`; `prepare-voice` ignores it. A missing value means `classic`. An unknown ID returns `visual_style_not_found` (exit code 2) before the source is fetched and before the request ID is reserved. `details` has `styleId` and `available`. `auto` belongs to Studio, so the kit refuses it too. The ID of a built-in style is permanent: a later kit may change its values, but does not rename or remove it. A run keeps the values it was made with.

`styleSurface` is `slide` for the dark Slide templates, `paper` for `slide-mixed-a`, `tour` for `html-tour-generated` and `repo-tour`, and `null` for every other template. A template with `null` accepts a valid `styleId` and ignores it, and its video equals one without the setting.

`run`, `generate`, `render`, `resume` and `status` return these fields only when a `styleId` was sent:

| Field | Value |
|---|---|
| `styleId` | The ID that was sent. |
| `styleApplied` | `true` when the template draws with the style. |
| `styleReason` | `template_unsupported`, only when `styleApplied` is `false`. |

The file is copied to `references/style-<sha256>.json` of the run and recorded as `generation.styleId` and `generation.styleHash`. `resume`, `revise-draft` and `regenerate-draft` use this copy, and a changed copy stops the run. `render --run-id` without the setting keeps the style, and the same ID keeps the copy. For a Slide another ID replaces it, and `classic` removes it. The page of a generated HTML Tour is written for one style, so another ID there returns `visual_style_conflict` (exit code 3) with `details: { pinned, requested }`; a run without a style has `classic` pinned. A new style draws again without AI or synthesis. Explicit `classic` records only `generation.styleId`, and a template that ignores the style records only `generation.styleIgnored`.

A custom generated Tour pack (`tourTheme` with its own `pagePrompt`) has `styleSurface: "tour"` when its page prompt has the markers `{{style:pageBackground}}` and `{{style:palette}}`. The kit replaces `{{style:NAME}}` with the color rules of the style before it sends the prompt. Names: `brand`, `pageBackground`, `palette`, `accent2Note`, `compareNote`, `exampleDim`, `accentBorder`, `inkStrong`, `inkBody`, `tileFill`, `tileEdge`, `terminalColors`, `surfaceRule`, `titleEffect`, `accentRule`, `skeletonBackground`. `templates/html-tour-generated/page-prompt.md` shows where each one belongs. A pack with any other name is rejected. A pack without markers ignores styles.

With a style other than `classic`, `generation.tourPage` holds the page after its fixed colors were replaced, and `generation.tourColorFixes` counts the changes as `{ classes, inline, css, attributes }`.

A style without a background photo hides the background of a brand profile and adds `background_hidden_by_style` to `data.brand.warnings`.

## V38 · Style suggestions and previews

`ai-profiles` returns `supportsStyleRecommend: true`. It covers the two flags below, `settings.styleId` and `style` in `templates recommend`, and `hash` and `previews` in `styles list`. An older kit rejects the flags with `invalid_arguments`.

| Flag of `templates recommend` | Rule |
|---|---|
| `--styles` | 1 to 40 unique style IDs that may be suggested. Without it, all built-in styles. |
| `--recent-styles` | 0 to 10 style IDs of the last videos, newest first. Repeats are allowed; only the first 3 places count. |

IDs the kit does not have are ignored in both flags, and an unknown recent ID keeps its place. When no ID of `--styles` exists, the suggestion is `classic`. A malformed ID, a repeated ID in `--styles` or a list that is too long returns `invalid_arguments` with exit code 2.

Every candidate whose `styleSurface` is not `null` gets a style, also without the flags:

```json
{ "template": "slide-mixed-a@1.0.0", "rank": 1, "score": 100, "match": 100, "penalty": 0, "matchedKind": "news-data",
  "settings": { "mixedProfile": "news", "styleId": "swiss" },
  "style": { "matchedKind": "news-data", "score": 100 } }
```

The kinds are those of the profile, with the `matchedKind` of the template first. A style gets 100, 60, 40 or 20 points when its `bestFor` holds the first, second, third or fourth kind. `classic` has 10 points and `matchedKind: null`. The points lost for recent use are the same as for templates. The style of the last video is left out while another style with points remains, so two styles alternate. Equal scores follow a hash of the source key and the style ID, so the order of `--styles` has no effect. The style never changes the rank of a template. The kit still refuses `styleId: "auto"`; the caller sends the suggested ID.

`styles list` returns two more keys for each style:

```json
{ "hash": "<sha256 of visual-style.json>",
  "previews": { "slide": "/…/runtime/styles/swiss/preview-slide.jpg", "paper": "/…/preview-paper.jpg", "tour": "/…/preview-tour.jpg" } }
```

The paths are absolute and name JPEG files of 540×960. A picture that is missing, unreadable or changed is `null`, never an error.
