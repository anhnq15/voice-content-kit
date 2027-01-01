# Scoring a topic

`score` is an integer from 0 to 100. It only orders topics inside one report.

Add the parts, using only what the evidence shows:

| Part | Points | What to look at |
|---|---|---|
| Breadth | 0 to 40 | Number of independent sources and feeds that carry the topic |
| Strength | 0 to 30 | The `metric` of its signals, compared with other signals of the same source |
| Freshness | 0 to 20 | How recent the signals and pages are |
| Content fit | 0 to 10 | Whether there is a clear angle for a short video |

Map what you see to points. Take the highest row that applies in each column.

| Level | Independent sources | Breadth | `metric` among signals of the same source | Strength | Newest signal or page, measured from `collectedAtUtc` | Freshness |
|---|---|---|---|---|---|---|
| Top | 4 or more | 40 | top quarter | 30 | 24 hours or less | 20 |
| High | 3 | 30 | second quarter | 22 | 2 to 3 days | 14 |
| Middle | 2 | 20 | third quarter | 14 | 4 to 7 days | 8 |
| Low | 1 | 10 | bottom quarter, or no `metric` | 6 | older or unknown | 2 |

Search volume (`google-trends-rss`) counts as the `metric` of its source and is ranked the same way. Two items from the same feed or domain are one source. Content fit is 10 for a clear angle, 5 for a weak one and 0 for none.

An `own-performance` signal reports how earlier videos on a `topicKey` did; raise or lower Strength accordingly.

Do not compare metrics of different sources directly: a search volume, a star count and a view count are different units. `dataforseo` carries several units, so compare its signals only with those of the same `metric` name. Its `trend_change_*` values are percent changes of search interest, and a negative value means the interest is falling. Its `view_count` is the total of a video found by search, of any age, so it says nothing about how new the topic is.

`confidence`:

- `high`: two or more independent sources, at least one of them a signal.
- `medium`: one signal source, confirmed by a page you read.
- `low`: a single unconfirmed signal, or web pages only.
