---
title: Voice Content Kit limits
type: reference
audience: [dev, ops]
sources:
  - src/services/source.mjs
  - src/services/digest.mjs
  - src/services/collectors/common.mjs
  - src/services/collectors/nvd.mjs
  - src/services/collectors/github-compare.mjs
  - src/services/collectors/github-repo.mjs
  - src/services/collectors/github-trending.mjs
  - src/services/compare-editorial.mjs
  - src/services/collectors/weekly.mjs
  - src/services/collectors/trend-topic.mjs
  - src/pipeline/series-plan.mjs
  - src/config/index.mjs
  - src/adapters/ai.mjs
  - src/pipeline/generate.mjs
  - src/pipeline/content-flow.mjs
  - src/services/content-duration.mjs
  - src/services/host-lock.mjs
  - src/contracts/config.v1.schema.json
last_verified: 2027-01-01
---

# Voice Content Kit limits

| Limit | Current value | Scope | Source |
|---|---|---|---|
| Input file | 240,000 bytes | Reading a source file. | [SourceService](../../src/services/source.mjs) |
| HTTP response and normalized source | 2,000,000 bytes | Reading HTML/RSS and checking size. | [SourceService](../../src/services/source.mjs) |
| HTTP URL | 4 redirects, at most 4 requests in flight and 20 reads per 10 seconds | The window is tracked within one SourceService. A collector waits for a free place, and the time limit of a read starts after the wait. Other reads return an error. Both DNS and redirects are checked. | [SourceService](../../src/services/source.mjs) |
| Prompt | At most 12,000 characters by default | `generation.maxPromptChars` per the schema. | [Config schema](../../src/contracts/config.v1.schema.json) |
| Digest in a prompt | An equal share per item, at least 120 characters each | When a share would be smaller, items are left out from the end. | [Digest](../../src/services/digest.mjs) |
| Article text stored in a digest | 6,000 characters | Each item, cut at a sentence end. | [Digest](../../src/services/digest.mjs) |
| `dropped` list | 100 entries | `weekly` and `cve-weekly`. `droppedCounts` counts all entries. | [Collector helpers](../../src/services/collectors/common.mjs) |
| Request record of `collect` | 64,000 bytes | Lists are cut until the record fits. A record over 65,536 bytes cannot be read back. | [Collector helpers](../../src/services/collectors/common.mjs) |
| Article reading of `weekly` | 240 seconds | Counted from the start of the command, waits included. | [Weekly collector](../../src/services/collectors/weekly.mjs) |
| NVD API | 1 request per 6 seconds, 30 seconds per request, 480 seconds in all | `cve-weekly`, and CVE links of `trend-topic` within its own limit. A failed page, including a network or DNS error, is tried again after 10, 30, and 60 seconds. | [NVD reader](../../src/services/collectors/nvd.mjs) |
| Articles of a trend topic | 2 to 6 articles of at least 400 characters, from 2 hosts, with at most 2 links read per host | `trend-topic`. `auto` reads the links of at most 5 topics, or 10 when `--topic-group` names several groups. | [Topic collector](../../src/services/collectors/trend-topic.mjs) |
| Link reading of `trend-topic` | 180 seconds | For all topics, waits and NVD retries included. | [Topic collector](../../src/services/collectors/trend-topic.mjs) |
| Source in a series plan | 9,000 characters, plus at most 1,500 for a trend topic | A digest or a topic gives every article an equal share. A topic allows one episode per 4 facts. | [Series planner](../../src/pipeline/series-plan.mjs) |
| GitHub API | 20 requests per collection, without a token | `github-compare`. GitHub allows 60 per hour per address. HTTP 403 or 429 ends the requests. | [GitHub facts](../../src/services/collectors/github-repo.mjs) |
| Stored GitHub facts | Used for 24 hours, and up to 7 days when the API cannot be reached | `data/cache/github-repos`. Cleanup may remove them. | [GitHub facts](../../src/services/collectors/github-repo.mjs) |
| Repository pairs | 20 repositories, 5 pairs tried | `github-compare`. Pairs that were used before do not count. | [Compare collector](../../src/services/collectors/github-compare.mjs) |
| README text in a comparison | 40,000 characters per repository | A prompt holds less: both READMEs share the space equally. | [Comparison text](../../src/services/compare-editorial.mjs) |
| READMEs read for `--angle repo-howto` | 15 per collection | `github-trending`. | [Trending collector](../../src/services/collectors/github-trending.mjs) |
| Plan repair | 0 to 2 attempts, depending on the template | `generation.repairAttempts` and the minimum in the section below. | [Generate pipeline](../../src/pipeline/generate.mjs) |
| Video render | 1 job per machine | A second job reports `lock_busy` immediately. | [Render lock](../../src/services/host-lock.mjs) |
| AI timeout | 120 seconds by default; configurable up to 3,600 seconds | `timeoutSeconds` per profile. | [Config](../../src/config/index.mjs) · [Schema](../../src/contracts/config.v1.schema.json) |
| AI response | 12,000,000 bytes on the wire and 2,000,000 bytes of text | Applies to the client-side transport. | [AI adapter](../../src/adapters/ai.mjs) |

## Plan repair attempts

When the AI returns a plan that does not match the schema, or a page with the wrong layout, the kit sends the error back for the AI to fix. `generation.repairAttempts` defaults to 0, but some content types have a minimum. The kit uses the larger of the config value and this minimum, so setting 0 does not turn off the extra calls.

| Content type | Minimum repair attempts |
|---|---|
| Templates with `promptFormat: legacy-slides`, including `my-editorial` created by `init` | 2 |
| The page generation step of an AI-written HTML Tour | 2 |
| Explicit `contentMode: short`, a series episode, or `durationPolicy: content`, counted per step and per provider | 2 |
| AI Frame, counted separately for planning, story review, and HTML generation | 2 |
| GitHub Trending source, or a comparison of two repositories | 2 |
| Other types | 0 |

## Video length

| Video | `durationPolicy: fixed`, or no switch | `durationPolicy: content` |
|---|---|---|
| Explicit `contentMode: short` | 120 to 180 seconds | 45 to 180 seconds |
| GitHub Trending | 150 to under 180 seconds | 45 to 180 seconds |
| Series episode | 120 to 180 seconds; the last one 60 to 180 | 45 to 180 seconds |
| Ad packs and templates with fixed pages | As the rows above | At most 180 seconds |
| `contentMode: long` | At most 1,800 seconds | Not available |

With `content`, the narration of a plan with `n` points should last `12 + 13 × n` seconds. A video is on target between 75% and 125% of that value. A plan has 3 to 10 points, and never more than the facts of the source, the scenes of the template minus 2, or 6 for a topic. [Rules](../../src/services/content-duration.mjs)

Duration repairs with `content` are counted for the whole run, apart from the content repairs above, and a resume does not reset them:

| Repair | Limit |
|---|---|
| After an estimate from the syllables the voice will read, without TTS. Not used after a measurement | 1 |
| After an estimate or a measurement together | 2 |
| AI Frame going back from the story review to the plan | 1 |
