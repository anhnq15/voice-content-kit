import { collect as autocomplete } from './autocomplete.mjs';
import { collect as dataforseo } from './dataforseo.mjs';
import { collect as feedCooccurrence } from './feed-cooccurrence.mjs';
import { collect as githubTrending } from './github-trending.mjs';
import { collect as googleTrendsRss } from './google-trends-rss.mjs';
import { collect as hackernews } from './hackernews.mjs';
import { collect as ownPerformance } from './own-performance.mjs';
import { collect as youtubeSearch } from './youtube-search.mjs';

export const SIGNAL_ADAPTERS = Object.freeze({
  'google-trends-rss': googleTrendsRss,
  'feed-cooccurrence': feedCooccurrence,
  'github-trending': githubTrending,
  hackernews,
  autocomplete,
  'youtube-search': youtubeSearch,
  'own-performance': ownPerformance,
  dataforseo,
});
