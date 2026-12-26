# Scoring a topic

`score` is an integer from 0 to 100. It only orders topics inside one report.

Add the parts, using only what the evidence shows:

| Part | Points | What to look at |
|---|---|---|
| Breadth | 0 to 40 | Number of independent sources and feeds that carry the topic |
| Strength | 0 to 30 | The `metric` of its signals, compared with other signals of the same source |
| Freshness | 0 to 20 | How recent the signals and pages are |
| Content fit | 0 to 10 | Whether there is a clear angle for a short video |

An `own-performance` signal reports how earlier videos on a `topicKey` did; raise or lower Strength accordingly.

Do not compare metrics of different sources directly: a search volume, a star count and a view count are different units.

`confidence`:

- `high`: two or more independent sources, at least one of them a signal.
- `medium`: one signal source, confirmed by a page you read.
- `low`: a single unconfirmed signal, or web pages only.
