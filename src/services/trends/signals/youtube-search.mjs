import { stripHtmlToText } from '../../rss.mjs';
import { SourceFormatError, failureWarning, makeSignal, mapLimit, notConfigured, readJson, seedsOf } from './shared.mjs';

const SOURCE = 'youtube-search';
const API = 'https://www.googleapis.com/youtube/v3';
// One search costs 100 of the default 10,000 daily quota units.
const SEEDS_PER_GROUP = 2;
const RESULTS = 10;
const RECENT_MS = 7 * 86_400_000;

async function itemsOf(fetchImpl, path, params) {
  const data = await readJson(fetchImpl, `${API}/${path}?${new URLSearchParams(params)}`);
  if (!Array.isArray(data?.items)) throw new SourceFormatError('Response has no items');
  return data.items;
}

export async function collect({ config, fetchImpl, now }) {
  const key = config.youtubeApiKey;
  if (!key) return notConfigured(SOURCE, 'CONTENTKIT_YOUTUBE_API_KEY is not set');
  const seeds = seedsOf(config, SEEDS_PER_GROUP);
  if (!seeds.length) return notConfigured(SOURCE, 'No seed keywords in the trends config');

  const results = await mapLimit(seeds, 2, async ({ topicGroup, seed }) => {
    try {
      const found = (await itemsOf(fetchImpl, 'search', {
        part: 'snippet', type: 'video', order: 'viewCount', maxResults: String(RESULTS), regionCode: config.geo,
        publishedAfter: new Date(now.getTime() - RECENT_MS).toISOString(), q: seed, key,
      })).filter((item) => item?.id?.videoId && item.snippet?.title);
      if (!found.length) return { videos: [] };
      const statistics = await itemsOf(fetchImpl, 'videos', {
        part: 'statistics', id: found.map((item) => item.id.videoId).join(','), key,
      });
      const views = new Map(statistics.map((item) => [item.id, Number.parseInt(item.statistics?.viewCount, 10)]));
      return { videos: found.map((item) => [item.id.videoId, makeSignal(SOURCE, now, {
        title: stripHtmlToText(item.snippet.title),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(item.id.videoId)}`,
        topicGroupHint: topicGroup,
        metric: 'view_count',
        value: views.get(item.id.videoId),
      })]) };
    } catch (error) {
      return { videos: [], warning: failureWarning(SOURCE, error) };
    }
  });
  return {
    signals: [...new Map(results.flatMap(({ videos }) => videos)).values()],
    warnings: results.flatMap(({ warning }) => (warning ? [warning] : [])),
  };
}
