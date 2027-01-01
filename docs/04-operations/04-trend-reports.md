---
title: Refresh the trend report
type: how-to
audience: [ops, dev]
sources:
  - src/pipeline/trends-analyze.mjs
  - src/services/trends/report-store.mjs
  - src/services/trends/skill-install.mjs
last_verified: 2026-12-26
---

# Refresh the trend report

This page runs one refresh by hand. First, [create the research workspace](../01-setup/03-configure-gateway.md#research-workspace-for-trend-analysis).

1. Collect signals and copy the evidence bundle into the workspace. Record `data.evidenceId`.

```sh
contentkit trends collect --config ./research.yaml --trends-config ./trends.json \
  --research-workspace ./trend-research --json --request-id collect-2026-12-26
```

   When `data.warnings` has a `youtube_*` code, check the key with `contentkit trends check-signal --config ./research.yaml --source youtube-search --json`. Fix the cause, then collect again with a new `--request-id`. [Warning codes](../02-architecture/03-data-flow.md#collect-trend-signals)

2. Analyze that bundle.

```sh
contentkit trends analyze --config ./research.yaml --evidence-id ev_... \
  --previous-report latest --research-workspace ./trend-research --json --request-id analyze-2026-12-26
```

`--research-workspace` checks the evidence bundle and the skill in the workspace before calling the Gateway. Optional flags `--research-mode <preferred|required|evidence_only>` and `--timeout-seconds <120..1800>` override the config defaults for a single run (`evidence_only` skips web search and calls the Gateway in `read_only` mode without a downgrade warning). To check whether the installed skill copies match the current kit before running, use `contentkit trends check-skill --workspace ./trend-research --json`. The command can wait up to `--timeout-seconds` (or the profile's `timeoutSeconds`).

3. Read the result.

```sh
contentkit trends show --config ./research.yaml --latest --json
```

If `analyze` returns `reconcile_pending`, Voice Kit does not know the outcome of the run yet. Wait a few minutes, then rerun the same command with the same `--request-id`. If the command returns `timeout` or `dispatch_unknown`, check the run status on the Gateway, then rerun with a new `--request-id`. When the run has been downgraded to `read_only` and the response is lost, the answer cannot be retrieved. If `researchMode` is `evidence_only`, the agent only analyzed the evidence bundle. When `warnings` contains `research_downgraded`, the cause is that the provider cannot search the web.

Evidence bundles and reports are in `data/trends/`. Back up this directory along with the rest of `data/`. The kit does not delete old reports on its own.

A trial with a real Gateway and provider has not been done. The steps above have only been verified with a fake Gateway.

## Using channel feedback

Check for `supportsTrendFocus` in `contentkit ai-profiles --json`. For a trend video, Studio selects an optional [script focus](../06-specs/01-voice-kit-v1.md#v22--rank-articles-by-trend) from Publisher measurements. Older clients can omit the flag. Keep the same focus when replaying a request ID. The report, research skill and source reservation are unchanged.
