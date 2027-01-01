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

## News and security vulnerabilities

| Collector | Use for | Default time window | Default item count |
|---|---|---|---|
| `weekly` | Group news by week and topic group. | 7 days | 12 |
| `tech24` | Get new technology news. | 24 hours | 20 |
| `cve` | Get CVE vulnerability information, without exploitation instructions. | 24 hours | 20 |

These collectors read only the declared feeds. List the feeds in a YAML or JSON file. Each feed has exactly one of the two keys `url` or `file`, and a file must be inside `paths.inputDirs`.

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

## Rank by trends

`tech24` and `weekly` can move articles that match topics of current interest to the top. You need a [trend report](04-trend-reports.md) already.

```sh
contentkit collect --config ./contentkit.yaml --collector tech24 \
  --collector-config ./tech24.yaml --sort-order trend_score \
  --trend-report latest --only-new --template my-editorial --json
```

`--only-new` skips articles already reserved for that template and takes the next one. With `tech24`, `weekly`, and `cve`, this flag requires `--template`. For `cve`, the key checked is the CVE ID. A `weekly` digest is reserved under `weekly:<period>:<group>`, so `--only-new` there skips only articles already used by a `url` or `tech24` run. To render a video about one topic, add `--trend-report latest --trend-topic ai/open-model` to the `run` command. When `data.warnings` contains `trend_report_stale`, the collection was sorted by publication date, so refresh the report.

## Dedup

Before calling AI, `generate` and `run` reserve the source in `data/state/history.db`. By default, the kit treats a run as a duplicate when the source, template, language, and Chibi on/off choice are the same. A duplicate run returns the status `skipped` along with the run that holds the reservation. The following three flags change how this is evaluated:

- `--dedup-policy source_only` considers only the source, so changing the template still counts as a duplicate.
- `--workflow-scope TÊN` (`TÊN` means a name) separates the dedup scope for each schedule.
- `--rerender --rerender-reason 'Lý do'` (`Lý do` means a reason) allows a deliberate re-creation and keeps a link to the previous version.

Look up the history with `contentkit history --config ./contentkit.yaml --limit 20 --json`.

## GitHub Trending with an uploaded Chibi profile

For a video using an uploaded profile, pass the same JSON file to collection and rendering. Use `collect --collector github-trending --only-new --template repo-tour --chibi true --chibi-profile ./profile.json` with the same workflow scope and dedup policy as the run. The profile hash participates in the reservation lookup. A held source is skipped before fetching its README. Draft generation omits the file.
