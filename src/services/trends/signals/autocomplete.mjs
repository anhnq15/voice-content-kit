import { SourceFormatError, failureWarning, makeSignal, mapLimit, notConfigured, readJson, seedsOf } from './shared.mjs';

const SOURCE = 'autocomplete';
const SEEDS_PER_GROUP = 10;

export async function collect({ config, fetchImpl, now }) {
  const seeds = seedsOf(config, SEEDS_PER_GROUP);
  if (!seeds.length) return notConfigured(SOURCE, 'No seed keywords in the trends config');

  const results = await mapLimit(seeds, 4, async ({ topicGroup, seed }) => {
    try {
      // ie/oe keep Vietnamese suggestions in UTF-8.
      const data = await readJson(fetchImpl,
        `https://suggestqueries.google.com/complete/search?client=firefox&hl=vi&q=${encodeURIComponent(seed)}&ie=utf-8&oe=utf-8`);
      if (!Array.isArray(data?.[1])) throw new SourceFormatError('Response has no suggestion list');
      return { signals: data[1].filter((title) => typeof title === 'string' && title.trim()).map((title, index) =>
        makeSignal(SOURCE, now, { title, topicGroupHint: topicGroup, metric: 'rank', value: index + 1 })) };
    } catch (error) {
      return { signals: [], warning: failureWarning(SOURCE, error) };
    }
  });
  return {
    signals: results.flatMap(({ signals }) => signals),
    warnings: results.flatMap(({ warning }) => (warning ? [warning] : [])),
  };
}
