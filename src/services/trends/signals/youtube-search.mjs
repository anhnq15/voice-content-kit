import { stripHtmlToText } from '../../rss.mjs';
import { YoutubeApiError, youtubeRequest } from '../youtube-api.mjs';
import { failureWarning, makeSignal, mapLimit, notConfigured, seedsOf } from './shared.mjs';

const SOURCE = 'youtube-search';
// One search takes one of the 100 daily `search.list` calls of a Google Cloud project.
const SEEDS_PER_GROUP = 2;
const RESULTS = 10;
const RECENT_MS = 7 * 86_400_000;

function warningOf(error) {
  return error instanceof YoutubeApiError && error.status
    ? { source: SOURCE, code: `youtube_${error.status}`, message: error.message }
    : failureWarning(SOURCE, error);
}

export async function collect({ config, fetchImpl, now }) {
  const key = config.youtubeApiKey;
  if (!key) return notConfigured(SOURCE, 'CONTENTKIT_YOUTUBE_API_KEY is not set');
  const seeds = seedsOf(config, SEEDS_PER_GROUP);
  if (!seeds.length) return notConfigured(SOURCE, 'No seed keywords in the trends config');

  let blocked = false; // A failure that every other keyword would repeat.
  const results = await mapLimit(seeds, 2, async ({ topicGroup, seed }) => {
    if (blocked) return { videos: [] };
    try {
      const found = (await youtubeRequest(fetchImpl, 'search', {
        part: 'snippet', type: 'video', order: 'viewCount', maxResults: String(RESULTS), regionCode: config.geo,
        publishedAfter: new Date(now.getTime() - RECENT_MS).toISOString(), q: seed,
      }, key)).filter((item) => item?.id?.videoId && item.snippet?.title);
      if (!found.length) return { videos: [] };
      const statistics = await youtubeRequest(fetchImpl, 'videos', {
        part: 'statistics', id: found.map((item) => item.id.videoId).join(','),
      }, key);
      const views = new Map(statistics.map((item) => [item.id, Number.parseInt(item.statistics?.viewCount, 10)]));
      return { videos: found.map((item) => [item.id.videoId, makeSignal(SOURCE, now, {
        title: stripHtmlToText(item.snippet.title),
        url: `https://www.youtube.com/watch?v=${encodeURIComponent(item.id.videoId)}`,
        topicGroupHint: topicGroup,
        metric: 'view_count',
        value: views.get(item.id.videoId),
      })]) };
    } catch (error) {
      if (error.status && error.status !== 'rate_limited') blocked = true;
      return { videos: [], warning: warningOf(error) };
    }
  });
  return {
    signals: [...new Map(results.flatMap(({ videos }) => videos)).values()],
    warnings: results.flatMap(({ warning }) => (warning ? [warning] : [])),
  };
}
