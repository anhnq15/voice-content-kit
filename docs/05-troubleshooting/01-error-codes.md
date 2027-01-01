---
title: Voice Content Kit error reference
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/services/cli-v1.mjs
  - src/app/doctor.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services
last_verified: 2026-12-29
---

# Voice Content Kit error reference

## Where to read errors

Without `--json`, the CLI prints the message to stderr. With `--json`, the error is in the JSON object on stdout, in `error.code`, `error.message`, `error.retryable`, and `error.details`. In that case stderr contains only progress. For example, when you choose a template that does not exist:

```json
{"schemaVersion":1,"requestId":"req-…","ok":false,"error":{"code":"capability_unavailable","message":"Unknown template nope","retryable":false,"details":{"template":"nope","reason":"template_not_installed"}}}
```

`retryable: true` means you can rerun the same command after the temporary condition has passed. If the message includes a run ID, run `contentkit status --run-id RUN_ID` to find out which step failed.

## Exit codes

| Exit code with `--json` | Meaning |
|---|---|
| 0 | The command completed. For `doctor`, you still have to read `data.ok`, because the command returns 0 even when some entries fail. |
| 2 | Invalid argument, JSON, or source. Fix the command before rerunning. |
| 3 | A precondition for running is missing, such as a busy lock, a missing token, or a run that is not ready. |
| 4 | Execution error, including Gateway errors and render errors. |

Without `--json`, a failed command returns 1. The exceptions are errors whose code starts with `lock_` and coded errors from `cleanup`, `cleanup-orphans`, and `discard-video`, which keep the exit codes in the tables below.

## Common messages

| Message | Cause | Resolution |
|---|---|---|
| `Provide exactly one of --text, --topic, --file or --url` | No source, or more than one source passed. | Keep 1 source flag. |
| `Source file is outside configured inputDirs` | The file is outside the allowed input directories. | Move the file into `inputs` or add the directory to `paths.inputDirs`. |
| `Page has insufficient readable article content` | The page does not have enough readable article content. | Choose another URL, or save the article as a Markdown file and use `--file`. |
| `Missing or invalid environment variable <tên>` (`<tên>` is the variable name) | The variable named in `tokenEnv` is not set or contains invalid characters. | Set the variable for the process that calls the CLI. |
| `Configure tools.browserBin or install Chromium on PATH` | No browser found. | Set `tools.browserBin`, then run `doctor`. |
| `captions.modelPath and tools.whisperBin are required for word captions` | The `word` caption mode is missing the model or the Whisper program. | Set both keys, or change `captions.mode` to `segment`. |
| Starts with `layout_violation:` during render | The page text overlaps the Chibi area. | Shorten the text of the named scene. [Layout rules](../02-architecture/05-video-layout.md) |

## Commands, configuration, and templates

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `invalid_arguments` | 2 | Wrong, missing, or conflicting arguments. | Read `error.message` to find the argument to fix. |
| `invalid_argument` | 2 | The `--guidance` file is missing, is not JSON, or does not pass `editorial-guidance.v1`, for example a text over 300 characters. Nothing was sent to the AI. | Fix the field named in `error.message`. |
| `invalid_json` | 2 | A JSON file or argument has a syntax error. | Fix the JSON. |
| `invalid_ai_account_policy` | 2 | The `--ai-account-policy` value has the wrong format. | Compare with the account selection section in the [Gateway guide](../01-setup/03-configure-gateway.md#choose-an-account-within-a-provider). |
| `invalid_plan` | 2 | An Ads plan chose a display style the pack does not allow. When the AI generates a bad plan, this code is in the run's attempt. | Choose a style the pack has, or regenerate the content. |
| `invalid_asset` | 2 | An image or font of the Ads pack is missing, of the wrong type, or outside the snapshot. | Fix the file named in `error.details`. |
| `capability_unavailable` | 3 | The template or renderer does not exist, is disabled, or does not support the selection. | See `details.reason`, then check `templates list` and the `capabilities` group in the config. |
| `chibi_unsupported_for_pack` | 3 | The pack in the Frame library has no space for a Chibi. | Turn Chibi off, or choose a Compare A/B pack or `frame-ads-chibi`. |
| `renderer_version_mismatch` | 3 | The run was created for a renderer version different from the installed one. | Create a new run from the same source. |
| `preflight_failed` | 3 | A voice, model, or media tool is missing. | Run `doctor` and fix the `unavailable` entries. |
| `precondition_failed` | 3 | Render requested while the run has no plan. | Run `resume` to finish generating content. |
| `layout_violation` | 4 | The AI-generated page still breaks the layout after the repair attempts. | Shorten the source, then start a new run. |
| `execution_error` | 4 | An execution error without its own code. | Read `error.message` and the run status. |

## Trend signal collection

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `trend_no_signals` | 4 | No `trends collect` adapter returned a signal. | Read `error.details.warnings` to see how each source failed, fix it, and rerun. [Warning codes](../02-architecture/03-data-flow.md#collect-trend-signals) |
| `signal_check_failed` | 4 | `trends check-signal` got no answer it can interpret, so nothing is known about the key. `error.details.cause` is `network` (no answer), `http` (HTTP 5xx), or `unexpected_response`. | Run the command again later. Do not replace the key because of this error. For `unexpected_response`, compare `error.details.httpStatus` with the [YouTube error list](https://developers.google.com/youtube/v3/docs/core_errors). |
| `trend_evidence_not_found` | 3 | `trends analyze` cannot find `data/trends/<evidenceId>/evidence.json`. | Check `--evidence-id` and `--config`, or rerun `trends collect`. |
| `trend_report_invalid` | 4 | The agent's answer is not exactly one valid JSON object, or the evidence cannot be traced. | Read `error.message`. Check that the evidence bundle is in `<workspace>/evidence/` and the skill is not outdated, then rerun. |
| `trend_research_not_allowed` | 3 | The profile's workspace has not enabled `allow_research`. | Set `allow_research = true` for that workspace on the Gateway and restart it. |
| `trend_research_workspace_not_ready` | 3 | `--research-workspace` is missing the `evidence/<evidenceId>.json` file, or is missing the skill, or the skill differs from the kit's version. The Gateway has not been called. | Read `error.details.missing`. Run `trends collect --research-workspace` and `trends install-skill`. |
| `trend_research_unsupported` | 3 | The provider cannot search the web and `trends.research` is `required`, or there is no `ai-cli-wrapper` profile. | Use the `claude` or `codex` provider, or set `trends.research: preferred`. |

`trends analyze` can also return `reconcile_pending` when the outcome of the run on the Gateway is unclear, including when querying the attempt again also fails. Call again with the same `--request-id`. With `timeout` and `dispatch_unknown`, calling again with the same `--request-id` does not open a new run, so check the Gateway and then use a different `--request-id`. `completed_payload_missing` means the Gateway did not keep the answer, and the next call runs it again. The `research_downgraded` warning in a report means the agent ran without a web search tool. The `report_text_truncated` warning means Voice Kit cut down text from the agent that was too long.

`collect` and `run` return 6 warnings in `data.warnings`, and the command does not fail because of them.

| Warning | Meaning | Resolution |
|---|---|---|
| guidance_unsupported_template | `--guidance` on a template with a generated Tour page. The narration step takes the guidance; the page step does not. The run still continues. | Use a Slide template when the guidance must reach every step. |
| guidance_truncated | The texts of the items for this command add up to more than 1,200 characters. The items after the first one that does not fit were left out. | Send fewer items, newest first. |
| trend_report_stale | The report was not found or is past `validUntilUtc`. `collect` sorted by `published_desc`. `--collector trend-topic` still uses a named topic; with `auto` it returns no topic and gives this code as `reason`. | Rerun `trends collect` and then `trends analyze`, then collect again. |
| trend_report_unreadable | `collect` hit a corrupt report file, named in `source`, and skipped that file. The `run`, `trends show`, `trends list`, and `analyze` commands only print a warning to stderr. | Delete or restore the file in `data/trends/reports/`. |
| trend_topic_not_found | `--trend-topic` is not in the report, so `run` ran without trend guidance. | Get the correct `topicKey` with `contentkit trends show --latest`. |
| trend_topic_unsupported_template | The template is Frame AI or auto-generated Tour, so the trend guidance cannot reach every step. The run still continues. | Use a Slide template when the script needs to follow the keywords. |
| github_rate_limited | GitHub refused an API request of `github-compare` with HTTP 403 or 429. The other repositories used stored facts of at most 7 days; those without facts could not be in a pair. | Wait an hour, then collect again. |
| github_repo_unavailable | The GitHub API gave no facts for the repository in `sourceKey`. | Nothing when the result has a pair. Otherwise, collect again later. |

## Sources

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `unsafe_source` | 2 | The URL contains credentials or points to an internal address, or the file is outside the allowed directories. | Use a public URL or move the file into `inputs`. |
| `source_blocked` | 4 | `preview-source` or item selection hit a URL that is not allowed. | Choose another public source. |
| `source_unavailable` | 4 | The selected source cannot be read. | Retry later or choose another source. |
| `source_changed` | 4 | The content changed after the preview. | Rerun `preview-source` and select the item again. |
| `source_needs_review` | 3 | The README does not have enough facts for a GitHub Trending video. With `durationPolicy: content`, the source, or the part of it that fits the prompt, has fewer than 3 facts; `details` then holds `reasonCode: insufficient_content`, `sourceType`, and `units`. | Choose another repo or a longer source, or use `durationPolicy: fixed`. |
| `trending_needs_review` | 3 | The script or duration of the GitHub Trending video still fails after the repair attempts. | Review the script and voice speed, or start a new run. |
| `duration_out_of_range` | 3 | The measured narration/video duration for `short` mode is outside its range after the repair attempts: 120–180 seconds, or 45–180 seconds with `durationPolicy: content`. | Adjust the narration length, voice tempo, or switch `contentMode` to `long` or `short_series`. |
| `overlay_layout_invalid` | 2 | `overlayLayout` in `--video-settings`, or the value of `templates check-layout`, has a wrong shape, or its caption or logo position cannot be used with the template. | For a wrong shape, fix the field in `details.field`. Otherwise read `details.violations`, then move the element with `templates check-layout`. [Position checks](../02-architecture/05-video-layout.md#caption-and-logo-position-of-frame-templates) |
| `brand_profile_invalid` | 2 | A file of `--brand-profile`, `--outro` or `brand check` cannot be used. `details.problems` lists every problem with `file`, `reason`, and the actual and expected value. | Fix each problem, then run `contentkit brand check` again. [File limits](../01-setup/04-prepare-media.md#channel-logo-label-hashtags-and-end-video) |
| `brand_profile_conflict` | 3 | `render --run-id` was given another brand than the run has pinned, or a brand for a run without one. `details` has the `pinned` and `requested` hash. | Leave the flags out to keep the brand of the run, or create a new run. |
| `visual_style_not_found` | 2 | `videoSettings.styleId` names a style the kit does not have. `auto` belongs to Studio and is not a style. `details` has `styleId` and the `available` IDs. | Choose an ID from `contentkit styles list`, or leave the setting out. |
| `visual_style_conflict` | 3 | `render --run-id` was given another `styleId` than the page of a generated HTML Tour was written for. `details` has `pinned` and `requested`; a run without a style has `classic` pinned. | Leave the setting out to keep the style of the run, or start a new run for another style. |
| `invalid_video_settings` | 2 | Invalid `videoSettings` combination (for example `targetMinutes` outside `long` mode `maxEpisodes` outside `short_series` mode, or `durationPolicy: content` with `long` mode). | Supply valid `contentMode` and mode-specific options matching `video-settings.v1.schema.json`. |
| `series_not_found` | 3 | No stored `series-plan/v1` exists for the given `--series-id`. | Run `contentkit series plan` first or check the `seriesId`. |
| `series_plan_invalid` | 4 | AI series plan failed `series-plan/v1` schema or episode ordering invariants after repair rounds. | Retry `contentkit series plan` or lower `--max-episodes`. |
| `collector_fetch_failed` | 4 | Every GitHub Trending page failed to load, or `cve-weekly` could not read all pages of NVD. | Rerun when the network is stable. For NVD, see `details.reason` and `details.startIndex`. |
| `snapshot_not_found` | 3 | No snapshot with the given ID. | Get `snapshotId` again from the `collect` result. |
| `snapshot_corrupt` | 3 | The snapshot is corrupt or its hash is wrong. | Rerun `collect`. |
| `snapshot_needs_review` | 3 | The snapshot lacks content, so it is not sent to the AI. | See `details.reasonCode`, then choose a source with enough content. |

## AI Gateway

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `credential_missing` | 3 | The token is missing or the Gateway reports that no credentials are present. | Check the variable in `tokenEnv` and log in to the provider on the Gateway machine. |
| `busy` | 4 | The Gateway has no free run slots. | Wait, then run `resume`. |
| `timeout` | 4 | Timed out waiting for the Gateway. | Check `status` before resending, because the Gateway may still be running. |
| `response_lost` | 4 | The connection dropped before the full result was received. | Check `status` and the Gateway log by `attemptId`. |
| `output_limit` | 4 | The response exceeds 2,000,000 bytes of text. | Shorten the source or change the model. |
| `legacy_error` | 4 | A `chat-completions` Gateway returned an error in the SSE stream. | See the Gateway log. |
| `dispatch_unknown` | 3 | The kit does not know whether the Gateway processed the dispatch. | Compare `status` with the Gateway log. Use `resume --resend-unknown` only when you accept sending one more request. |
| `reconcile_pending` | 3 | The Gateway reports that the dispatch is still running or has no conclusion. | Wait, then run `resume`. |
| `completed_payload_missing` | 3 | The Gateway reports completion but no longer keeps the result. | The operator decides whether to resend. |

When the Gateway returns an HTTP error without its own code, the code has the form `http_502`.

## Runs, drafts, and profiles

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `not_found` | 3 | The named run, request, or file does not exist. With `collect --collector trend-topic`, the trend report or the topic in it does not exist. | Check the ID and path. For a topic, list the keys with `contentkit trends show --latest`. |
| `run_active` | 3 | Another process is handling this run. | Wait for that process to finish. |
| `conflict` | 3 | `--request-id` was already used for a different command or content. A call with `--guidance`, or a request ID bound by such a call, returns `request_conflict` instead. | Use a new request ID. |
| `unsupported_schema_version` | 3 | The history DB was created by a newer kit version. | Use the newer kit version. Do not edit the DB by hand. |
| `content_unavailable` | 3 | The run has no plan yet or the content has been deleted. | Run `resume`, or create a new run if the content was deleted. |
| `content_action_unsupported` | 3 | The operation is available only for Slide. | Use a Slide template. |
| `voice_unavailable` | 3 | No WAV matches `--voice-key`. | Rerun `prepare-voice`. |
| `profile_unavailable` | 4 | The Studio profile is missing a voice or AI route, or the version does not exist. | Run `validate-profile` to see the failing field. |
| `revision_conflict` | 4 | The profile has been saved at a newer version. | Reload the profile, then save again. |
| `request_conflict` | 3 or 4 | Exit 3: a call with `--guidance` reused a request ID with another file, command or content, or a call reused the request ID of a call with `--guidance` while leaving the flag out or changing the command or content. Exit 4: the request ID was already used to save a different profile. | Use a new request ID. |
| `profile_capacity` | 4 | The profile file exceeds 4 MB. | Archive the old file and contact the kit owner. |

## Render lock

Each machine renders only 1 video at a time. A second render command fails immediately instead of queuing.

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `lock_busy` | 3 | Another render is holding the lock. | Wait for that render to finish, then rerun. |
| `lock_recovery_blocked` | 3 | The kit cannot verify that the previous render has stopped. On Windows, this error always occurs because the lock supports only Linux and macOS. | See `details.reason` and check the previous render's process. On Windows, move the render step to Linux or macOS. |
| `lock_delegation_invalid` | 3 | The lock token passed by Studio is no longer valid. | Rerun from Studio. |

## Data cleanup

When an error in this group occurs, the kit stops before deleting the file being checked. Do not edit journals or receipts by hand to make the command continue.

| Code | Exit code | Cause | Resolution |
|---|---|---|---|
| `receipt_not_found` | 3 | No receipt file. | Check the path in `paths.receiptsDir`. |
| `receipt_outside_root` | 3 | The receipt is outside `paths.receiptsDir`. | Use a receipt that Studio placed in this directory. |
| `invalid_receipt` | 3 | The receipt has invalid JSON or an invalid schema. | Export the receipt again. |
| `cleanup_not_eligible` | 3 | The receipt says cleanup is not yet allowed. | Wait for Publisher to confirm all targets. |
| `target_not_eligible` | 3 | A publish target is not yet in a state that allows cleanup. | Complete or reconcile that target. |
| `target_digest_mismatch` | 3 | The target list does not match the digest in the receipt. | Export the receipt again. |
| `incomplete_target_evidence` | 3 | A target is missing the ID, URL, or confirmation time. | Reconcile the target on Publisher. |
| `staged_evidence_mismatch` | 3 | The copy Publisher received does not match the hash. | Hand off the correct artifact again. |
| `invalid_artifact_id` | 3 | The artifact ID is not in the form `sha256:<64 ký tự hex>` (64 hex characters). | Get the ID again from `status`. |
| `artifact_id_mismatch` | 3 | The receipt belongs to a different artifact. | Use the receipt of the correct run. |
| `artifact_not_found` | 3 | The run has no artifact. | Check the run ID again. |
| `artifact_pinned` | 3 | The artifact is being previewed or handed off. | Wait for that operation to finish, then rerun. |
| `manifest_not_found` | 3 | No manifest in the output directory. | Check `paths.outputDir`. |
| `artifact_integrity_mismatch` | 3 | The artifact on disk fails the check. | Keep the file and investigate before cleaning up. |
| `artifact_hash_mismatch` | 3 | The hash in the receipt differs from the hash on disk. | Check that the receipt belongs to the correct video version. |
| `file_hash_mismatch` | 3 | A file of the run has been modified. | Keep the file and investigate. |
| `invalid_ownership_record` | 3 | The run's `ownership.json` is corrupt. | Restore the file from a backup. |
| `owned_file_missing` | 3 | A file of the run disappeared before cleanup. | Check whether another process deleted the file. |
| `invalid_file_type` | 3 | The run directory contains an entry that is not a regular file. | Inspect the entry and move it out. |
| `path_outside_root` | 3 | A path to be cleaned is outside the storage area. | Check the `paths` group in the config. |
| `protected_path_violation` | 3 | The path belongs to a template, voice sample, model cache, or browser profile. | Separate that area from the run directory. |
| `symlink_not_allowed` | 3 | There is a symlink in the directory to be cleaned. | Replace the symlink with a real file. |
| `symlink_escape` | 3 | A symlink leads outside the storage area. | Remove that symlink. |
| `cleanup_file_conflict` | 3 | A file was replaced after the kit wrote the cleanup journal. | Keep the new file and investigate. |
| `cleanup_journal_conflict` | 3 | The cleanup journal belongs to a different receipt or plan. | Use the original receipt or hash again. |
| `cleanup_journal_corrupt` | 3 | The cleanup journal cannot be read. | Restore the journal from a backup. |
| `content_purge_blocked` | 3 | The draft has changed, has been rendered before, or has files used by another run. | Use the video cleanup procedure for rendered runs. |

### Workspace permissions

| Code | Exit | Cause | Action |
|---|---|---|---|
| `agent_not_allowed` | 4 | The Gateway rejected an agent request for this workspace. | Check the workspace ID and its `allow_agent` flag before starting a new job. |
