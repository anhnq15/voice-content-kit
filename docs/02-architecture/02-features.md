---
title: Voice Content Kit features
type: reference
audience: [dev, ops]
sources:
  - src/app/cli.mjs
  - src/app/index.mjs
  - src/config/index.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/video.mjs
  - src/services/media/render.mjs
last_verified: 2027-01-01
---

# Voice Content Kit features

The kit has 29 commands. Run `contentkit --help` to see all parameters of each command. Every command accepts `--json` to return a JSON object on stdout, for use when another program calls the kit. [`tests/docs-reference.test.mjs`](../../tests/docs-reference.test.mjs) compares the list below with `src/app/cli.mjs`.

## Set up and check

| Command | What it does |
|---|---|
| `contentkit init` | Creates `contentkit.yaml`, the `inputs` directory, and the `my-editorial` template to edit. |
| `contentkit doctor` | Checks the run directory, templates, Gateway, and media tools on the current machine. |
| `contentkit templates` | `list` lists templates, `check` checks a pack, `recommend` ranks templates for a collected snapshot and suggests a visual style for each one that can draw with it, `preview` returns an HTML preview page of a pack in the Frame library, `check-layout` checks a caption and logo position on a Frame template. |
| `contentkit chibi` | `list` lists the shared Chibi characters, `check` checks a character profile. |
| `contentkit brand` | `check` checks a brand profile, or a single logo, outro or background file, and returns its measured facts. Writes nothing. |
| `contentkit styles` | `list` returns the visual styles for `videoSettings.styleId`, with title, mode, fonts, main colors, file hash and preview pictures. |
| `contentkit ai-profiles` | Lists Gateway profiles and reports whether the kit accepts an AI account selection from Studio. |

## Sources and content

| Command | What it does |
|---|---|
| `contentkit collect` | Reads a file, URL, or RSS, or runs the `github-trending`, `github-compare`, `weekly`, `tech24`, `cve`, `cve-weekly`, or `trend-topic` collector, then saves a snapshot. `github-trending` can look for repositories for an install guide, and `github-compare` picks two repositories to compare. `tech24` and `weekly` can rank articles by a trend report, and `trend-topic` gathers the articles of one topic. The command does not call AI. [How to collect sources](../04-operations/02-collect-sources.md) |
| `contentkit generate` | Generates a plan, script, and metadata from a source or a snapshot. `--guidance` adds the approved editorial guidance to the prompt. |
| `contentkit run` | Generates content, then renders an MP4 in the same run. `--trend-topic` adds the keywords of a trend topic to the prompt, and `--guidance` the approved editorial guidance. |
| `contentkit status` | Reads status by `--run-id` or `--lookup-request-id`. |
| `contentkit resume` | Continues a run from a still-valid checkpoint. |
| `contentkit history` | Looks up run history and dedup. `history import` imports history from a manifest. |
| `contentkit trends collect` | Gathers trend signals from up to 8 sources (`dataforseo` is paid and off by default) into an evidence bundle. The command does not call AI. [How signals are collected](03-data-flow.md#collect-trend-signals) |
| `contentkit trends check-signal` | Tests the YouTube API key with one request and reports why Google refuses it. Writes nothing to disk. [Check the YouTube key](03-data-flow.md#check-the-youtube-key) |
| `contentkit trends analyze` | Sends the evidence bundle to the research agent through the AI Gateway, checks the answer, and writes a trend report. `--guidance` adds the guidance for choosing topics. [How analysis works](03-data-flow.md#analyze-trends) |
| `contentkit trends show` | Reads a trend report by `--id` or `--latest`. |
| `contentkit trends list` | Lists trend reports, newest first. |
| `contentkit trends install-skill` | Copies the `trend-research` skill into the research workspace. |
| `contentkit series plan` | Calls AI to split a source into a validated `series-plan/v1` outline of 1 to `maxEpisodes` short episodes (`<= 180s` each). For a `trend-topic` snapshot the prompt has the topic, and the facts of the articles limit the number of episodes. |
| `contentkit series show` | Reads a stored `series-plan/v1` outline by `--series-id`. |

## Voice-over and video

| Command | What it does |
|---|---|
| `contentkit render` | Renders an MP4 from a generated run or from an existing plan. |
| `contentkit prepare-voice` | Creates the WAV and captions for a Slide run without exporting an MP4. |
| `contentkit preview-voice` | Checks the hash, then returns the path of the prepared WAV. |

## Commands for Studio

| Command | What it does |
|---|---|
| `contentkit preview-source` | Reads JSON from stdin and returns up to 10 items of a URL or RSS to choose from. |
| `contentkit validate-profile` | Reads JSON from stdin and checks a voice selection together with an AI route. |
| `contentkit profile-save` | Saves a checked selection as a new profile version. |
| `contentkit inspect-content` | Returns the captured source, the plan, and the actions the run allows. |
| `contentkit revise-draft` | Creates a child Slide draft from an edited plan. The parent stays unchanged. |
| `contentkit regenerate-draft` | Regenerates a child Slide draft from the parent's source and template. |

## Cleanup

| Command | What it does |
|---|---|
| `contentkit cleanup` | Cleans up the MP4 and private data of a run after checking the handoff receipt. `--orphans` does the same work as `cleanup-orphans`. |
| `contentkit cleanup-orphans` | Cleans up runs that failed or were abandoned more than 7 days ago and WAV cache unused for more than 14 days. |
| `contentkit discard-video` | Deletes a video version that has not been handed off, after matching the ID and 2 hashes. |
| `contentkit purge-content` | Deletes the content of a draft that has never been rendered to video. |

The cleanup commands, except `discard-video`, have `--dry-run` for previewing. [How to clean up and back up](../04-operations/03-cleanup-backup.md)

## Video types

| Type | `renderer.composition` | Plan schema | Representative templates |
|---|---|---|---|
| Slide | `editorial-slides` | `slide-plan/v1` | `editorial-vertical`, `slide-mixed-a`, `slide-algorithm`, `repo-card` |
| HTML Tour | `html-tour` | `tour-plan/v1` | `html-tour-generated`, `html-tour-chibi`, `repo-tour` |
| Frame | `frame` | `frame-plan/v1` | `frame-ai`, `frame-chibi`, `repo-frame`, and 28 packs in `templates/frame-library` |
| Ads | `ads-video` | `ads-plan/v1` | `ads-vertical` |

Captions have 3 modes: `segment` by segment, `word` word by word using Whisper, and `disabled` to turn them off. The voice comes from a profile in the config or from the run's reference audio.

## Node API

`createApp(config)` in [`src/app/index.mjs`](../../src/app/index.mjs) provides the same operations to Node programs. This module also exports adapters that read the configuration of the legacy Voice UI and scheduler.
