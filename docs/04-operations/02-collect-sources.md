---
title: Collect sources
type: how-to
audience: [ops, dev]
sources:
  - src/app/cli.mjs
  - src/services/source.mjs
  - src/services/collectors
  - src/services/history-store.mjs
last_verified: 2027-01-01
---

# Collect sources

`contentkit collect` reads a source and saves it as a snapshot in `data/snapshots`. The snapshot keeps the text, the hash, and where it came from, so content generated later does not change when the original page does. This command does not call AI.

## Read a source

Choose exactly 1 source flag per run.

```sh
contentkit collect --config ./contentkit.yaml --file ./inputs/bai.md --json
contentkit collect --config ./contentkit.yaml --url https://example.com/ --json
contentkit collect --config ./contentkit.yaml --rss-url https://example.com/rss.xml --json
contentkit collect --config ./contentkit.yaml --rss-file ./inputs/feed.xml --json
```

Each item in `data.items` has a `snapshotId`, a `sourceKey`, and a `state`. When `state` is `ready`, use the snapshot to create a video:

```sh
contentkit run --config ./contentkit.yaml --template my-editorial \
  --snapshot-id SNAPSHOT_ID --json
```

When `state` is `needs_review`, the source lacks content and the kit does not send it to AI. The reason is in `provenance.reasonCode`; for example, `insufficient_rss_snippet` means the RSS summary is too short. Choose another source, or save the article as a Markdown file and use `--file`.

Each item also has a `profile`, which says what the source is good for:

- `profile.kinds` lists 1 to 4 kinds, the best fit first: `repo-intro`, `repo-howto`, `repo-compare`, `compare`, `news-brief`, `news-data`, `news-explainer`, `cve-alert`, `cve-digest`, or `weekly-digest`.
- `profile.signals` holds the values behind them, such as the number of facts, words, and figures, whether the text has install and run commands, and the CVSS score.

The kit computes the profile with fixed rules, without AI. To see which templates suit the snapshot, rank the ones you consider:

```sh
contentkit templates recommend --config ./contentkit.yaml --snapshot-id SNAPSHOT_ID \
  --candidates slide-mixed-a@1.0.0,frame-data-chart-nyt@1.0.0,repo-card@1.1.0 --json
```

`data.recommended` is the first choice, and `data.rejected` gives the reason for each template that cannot show the source. Add `--recent` with the templates of your last videos, newest first, to avoid using the same one again. [All flags and fields](../06-specs/01-voice-kit-v1.md#v30--content-profile-and-template-recommendation)

### Hold back sources with too few facts

For videos made with `durationPolicy: content`, add `--duration-policy content`:

```sh
contentkit collect --config ./contentkit.yaml --url https://example.com/ \
  --duration-policy content --json
```

Each item then has `contentUnits`, the number of facts in the full text. An item with fewer than 3 facts gets the state `needs_review` with the reason `insufficient_content`. With `github-trending` such a repo does not count toward `--limit`, so the next one is tried. With `tech24` and `cve` it still uses a place. `--duration-policy fixed` is the same as no flag. When you repeat a `--request-id`, repeat the same flag, or the command returns `conflict`.

## GitHub Trending

```sh
contentkit collect --config ./contentkit.yaml --collector github-trending \
  --windows daily,weekly --limit 5 --json
```

The collector reads the Trending page and each repo's README. By default, the command reads the 3 windows `daily`, `weekly`, and `monthly` and returns at most 5 repos. Add `--only-new` with `--template ID` to skip repos already reserved for that template. The `collector_fetch_failed` error means that every page failed to load.

When the page shows how many stars a repo gained, the snapshot has `starsGained` and `starsWindow` (`daily`, `weekly`, or `monthly`) in `provenance.repo`.

### Repos for an install guide

```sh
contentkit collect --config ./contentkit.yaml --collector github-trending \
  --angle repo-howto --workflow-scope studio-repo-howto --dedup-policy source_only \
  --only-new --template slide-mixed-a --action run --limit 1 --json
```

`--angle repo-howto` returns only repos whose README has both an install and a run command. The script made from such a snapshot is an install guide, and `run` needs no extra flag for it. For a template ranking, add `--angle repo-howto` to `templates recommend`.

- **Scope.** `--workflow-scope` is required and cannot be `default`. Use the same scope for `run`. It keeps install videos apart from introductions, so each repo can have one of both. Do not use this scope for a schedule that makes introductions.
- **7-day rule.** A repo that got a video in another scope in the last 7 days is skipped. `--recent-days` takes 0 to 90, and 0 turns the rule off. Runs that are still open count; failed runs and script drafts do not. A video that was never published counts too, because the kit does not know about publishing.

When nothing is left, `data.items` is empty and `provenance.shortfall.reason` is `no_angle_match`. `recentlyUsedCount` and `angleMismatchCount` in `provenance` tell how many repos each rule skipped.

## Compare two GitHub repos

```sh
contentkit collect --config ./contentkit.yaml --collector github-compare \
  --only-new --template frame-compare-a-b --workflow-scope studio-source-only \
  --dedup-policy source_only --json
```

The collector takes the first 20 repos of the weekly and daily Trending pages, reads their topics from the GitHub API, and returns one snapshot with the best pair. No GitHub token is needed. Two repos make a pair for one of two reasons, given in `provenance.pairReason`:

- `shared_topic`: they share a specific topic such as `ocr`.
- `contrast`: they share at least two broad topics such as `ai` and `mcp`, and the smaller or much younger one gained more stars.

Both READMEs need at least 120 words. The snapshot has the kind `text`, so `repo-card`, `repo-tour`, and `repo-frame` cannot show it. The `frame-compare-a-b` templates fit best. A pair is made once, whatever the order on the page, and both repos can still have their own videos.

Without a pair, the command succeeds with empty `data.items`, and `provenance.shortfall.reason` says why:

| Reason | Meaning |
|---|---|
| `no_pair` | No two repos fit together today. |
| `all_pairs_used` | Every pair already has a video in this scope. |
| `readme_insufficient` | The READMEs of the pairs are too short. |
| `repo_facts_unavailable` | The GitHub API gave facts for fewer than 2 repos. See `data.warnings`. |

## News and security vulnerabilities

| Collector | Use for | Default time window | Default item count |
|---|---|---|---|
| `weekly` | Group news by week and topic group. | 7 days | 12 |
| `tech24` | Get new technology news. | 24 hours | 20 |
| `cve` | Get CVE vulnerability information, without exploitation instructions. | 24 hours | 20 |
| `cve-weekly` | Put the most serious CVEs of a week into one digest. | 7 days | 10 |

`weekly`, `tech24`, and `cve` read only the declared feeds. `cve-weekly` reads the NVD API and takes no feeds. List the feeds in a YAML or JSON file. Each feed has exactly one of the two keys `url` or `file`, and a file must be inside `paths.inputDirs`.

```yaml
collector: tech24
feeds:
  - id: mau
    publisher: Nguồn mẫu
    file: inputs/feed.xml
```

```sh
contentkit collect --config ./contentkit.yaml --collector tech24 \
  --collector-config ./tech24.yaml --json
```

With `weekly`, add `--period 2026-W50` and `--topic-group ai`. Use `--window-hours`, or `--window-start` with `--window-end`, to change the time window. `--now` sets the current time when you need to rerun for a past moment.

A feed of `weekly` can have `maxItems`, from 1 to 50, so one busy feed does not fill the digest. The articles left out are in `dropped` with the reason `feed_limit_exceeded`. `weekly` stops reading article pages 240 seconds after it started. The remaining articles keep the text of their feed, with `fallbackReason: "time_budget"`.

### Weekly digests on a schedule

Use `--period auto` for a digest that runs once a week. It needs `--now`, the time the schedule should have run, and takes an optional `--timezone` such as `Asia/Ho_Chi_Minh` (`UTC` by default). The window is the 7 days before `--now`. The period is the ISO week that the middle of this window falls in, so a run that starts late keeps its name.

```sh
contentkit collect --config ./contentkit.yaml --collector weekly --topic-group ai \
  --now 2027-01-03T13:00:00Z --period auto --timezone Asia/Ho_Chi_Minh \
  --collector-config ./weekly.yaml --json

contentkit collect --config ./contentkit.yaml --collector cve-weekly \
  --now 2027-01-04T02:30:00Z --period auto --timezone Asia/Ho_Chi_Minh --json
```

`cve-weekly` keeps CVEs that were published in the window with CVSS 7.0 or more, and CVEs that CISA added to its list of exploited vulnerabilities in those days. Exploited CVEs come first, then the higher score. `--limit` takes 3 to 10. Instead of `auto`, `--period` also takes an ISO week such as `2026-W53`, from Monday to Sunday in UTC. A CVE without a patch link, an advisory, or a description is left out and listed in `dropped` with the reason `needs_review`. With fewer than 3 CVEs the snapshot is `needs_review`.

NVD is slow: a real week took about 2 minutes, and the collector may take up to 8 minutes. Allow 600 seconds. When NVD keeps failing, the command returns `collector_fetch_failed` and writes no snapshot.

The filter that removes exploitation instructions covers `cve` and `cve-weekly`. `trend-topic` uses it too, for articles about a CVE and for the topic group `security`. A CVE article that arrives through `--url`, `tech24`, or `weekly` does not pass it.

## Rank by trends

`tech24` and `weekly` can move articles that match topics of current interest to the top. You need a [trend report](04-trend-reports.md) already.

```sh
contentkit collect --config ./contentkit.yaml --collector tech24 \
  --collector-config ./tech24.yaml --sort-order trend_score \
  --trend-report latest --only-new --template my-editorial --json
```

`--only-new` skips articles already reserved for that template and takes the next one. With `tech24`, `weekly`, `cve`, and `cve-weekly`, this flag requires `--template`. For `cve`, the key checked is the CVE ID. A `weekly` digest is reserved under `weekly:<period>:<group>`, so `--only-new` there skips only articles already used by a `url` or `tech24` run. With `--period auto`, `weekly` and `cve-weekly` check only the key of the digest. When it is used, the command returns no items and one `dropped` entry with the reason `already_used`. Articles and CVEs that had their own video stay in such a digest. To render a video about one topic, add `--trend-report latest --trend-topic ai/open-model` to the `run` command. When `data.warnings` contains `trend_report_stale`, the collection was sorted by publication date, so refresh the report.

## Articles about one trend topic

`trend-topic` reads the links that a [trend report](04-trend-reports.md) gives for one topic and puts 2 to 6 articles into one snapshot. Use it to make a series.

```sh
contentkit collect --config ./contentkit.yaml --collector trend-topic \
  --trend-topic auto --topic-group ai --only-new --template slide-mixed-a@1.0.0 \
  --workflow-scope studio-source-only --duration-policy content --json
```

Name a topic such as `ai/open-model`, or use `auto`. With `auto`, pinned topics come first, then the higher score. The first topic with enough readable links is returned. `--topic-group security,ai,tech` ranks several groups together by score; without the flag, all groups count.

- **Links.** Video sites, social networks, and pages with exploits are skipped. A link that cannot be read only drops itself. `provenance.links` shows which links were used and why the others were not. A topic needs at least 2 articles from 2 hosts.
- **`--only-new`.** A topic that got a video in this scope in the last 30 days is skipped. `--recent-days` takes 0 to 90, and 0 turns the rule off.
- **`--exclude-topics ai/agents,ai/chips`.** With `auto`, skips up to 50 topics, also pinned ones. Use it for topics whose series is still open.
- **CVE links.** The record comes from the NVD API. A CVE without a description or a patch link is left out.

The collector may read for 180 seconds. Allow 300 seconds. When no topic fits, the command succeeds with empty `data.items`, and `data.reason` says why:

| Reason | Meaning |
|---|---|
| `no_topic` | No topic has 2 readable articles. |
| `all_topics_used` | Every topic with enough links had a video recently. |
| `all_topics_excluded` | Every topic with enough links was excluded or had a video recently. |
| `trend_report_stale` | The report has expired. Refresh it. A named topic still works and only gives a warning. |

Then plan the series with the `snapshotId`. [Make a series from a topic](04-trend-reports.md#make-a-series-from-a-topic)

## Dedup

Before calling AI, `generate` and `run` reserve the source in `data/state/history.db`. By default, the kit treats a run as a duplicate when the source, template, language, and Chibi on/off choice are the same. A duplicate run returns the status `skipped` along with the run that holds the reservation. The following three flags change how this is evaluated:

- `--dedup-policy source_only` considers only the source, so changing the template still counts as a duplicate.
- `--workflow-scope TÊN` (`TÊN` means a name) separates the dedup scope for each schedule.
- `--rerender --rerender-reason 'Lý do'` (`Lý do` means a reason) allows a deliberate re-creation and keeps a link to the previous version.

Look up the history with `contentkit history --config ./contentkit.yaml --limit 20 --json`.

## GitHub Trending with an uploaded Chibi profile

For a video using an uploaded profile, pass the same JSON file to collection and rendering. Use `collect --collector github-trending --only-new --template repo-tour --chibi true --chibi-profile ./profile.json` with the same workflow scope and dedup policy as the run. The profile hash participates in the reservation lookup. A held source is skipped before fetching its README. Draft generation omits the file.
