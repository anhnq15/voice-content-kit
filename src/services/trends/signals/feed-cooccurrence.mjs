import {
  fetchFeedSource, normalizeFeedSpecs, parseItemTimestamp, parseNewsFeedBody, safeCanonicalItemUrl,
} from '../../collectors/common.mjs';
import { SourceFormatError, failureWarning, makeSignal, mapLimit, notConfigured, readBody } from './shared.mjs';

const SOURCE = 'feed-cooccurrence';
const WINDOW_MS = 72 * 3_600_000;
const PER_GROUP = 30;
const SIMILARITY = 0.5;

const tokens = (title) => new Set(title.normalize('NFC').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 1));

/** Two headlines tell the same story when they share most of their words. */
function sameStory(a, b) {
  if (a.url === b.url) return true;
  const shared = [...a.words].filter((word) => b.words.has(word)).length;
  return shared >= 3 && shared / (a.words.size + b.words.size - shared) >= SIMILARITY;
}

async function readFeed(entry, fetchImpl, now) {
  try {
    const [spec] = normalizeFeedSpecs([entry]);
    let failure;
    const fetched = await fetchFeedSource(spec, {
      fetchPage: async (url) => {
        try {
          return await readBody(fetchImpl, url);
        } catch (error) {
          failure = error;
          throw error;
        }
      },
    }, { fetchedAt: now.toISOString() });
    if (!fetched.ok) throw failure ?? new Error(fetched.errorCode);
    let parsed;
    try {
      parsed = parseNewsFeedBody(fetched);
    } catch {
      throw new SourceFormatError('Response is not a feed');
    }
    if (!parsed.items.length) throw new SourceFormatError('Feed has no items');
    return { items: parsed.items };
  } catch (error) {
    return { warning: failureWarning(SOURCE, error, entry.name ?? entry.id ?? new URL(entry.url).hostname) };
  }
}

function cluster(items) {
  const stories = [];
  for (const item of items) {
    const story = stories.find((candidate) => sameStory(candidate.first, item));
    if (story) {
      story.feeds.add(item.feed);
    } else {
      stories.push({ first: item, feeds: new Set([item.feed]) });
    }
  }
  return stories.sort((a, b) => b.feeds.size - a.feeds.size || b.first.publishedMs - a.first.publishedMs);
}

export async function collect({ config, fetchImpl, now }) {
  const entries = new Map(config.groups.flatMap(({ feeds }) => feeds.map((feed) => [feed.url, feed])));
  if (!entries.size) return notConfigured(SOURCE, 'No feeds in the trends config');

  const results = new Map(await mapLimit([...entries], 4, async ([url, entry]) => [url, await readFeed(entry, fetchImpl, now)]));
  const warnings = [...results.values()].flatMap(({ warning }) => (warning ? [warning] : []));
  const signals = config.groups.flatMap(({ topicGroup, feeds }) => {
    const items = feeds.flatMap(({ url: feed }) => (results.get(feed).items ?? []).flatMap((item) => {
      const link = safeCanonicalItemUrl(item.link);
      const published = parseItemTimestamp(item.publishedAt);
      const stale = published.ok && now.getTime() - published.ms > WINDOW_MS;
      return link.ok && item.title && !stale
        ? [{ feed, title: item.title, url: link.canonicalUrl, words: tokens(item.title), publishedMs: published.ms ?? 0 }]
        : [];
    }));
    return cluster(items).slice(0, PER_GROUP).map(({ first, feeds: seen }) => makeSignal(SOURCE, now, {
      title: first.title, url: first.url, topicGroupHint: topicGroup, metric: 'feed_count', value: seen.size,
    }));
  });
  return { signals, warnings };
}
