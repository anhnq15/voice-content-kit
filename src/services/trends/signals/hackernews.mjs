import { SourceFormatError, failureWarning, makeSignal, mapLimit, readJson } from './shared.mjs';

const SOURCE = 'hackernews';
const API = 'https://hacker-news.firebaseio.com/v0';
const LIMIT = 30;

export async function collect({ fetchImpl, now }) {
  try {
    const ids = await readJson(fetchImpl, `${API}/topstories.json`);
    if (!Array.isArray(ids) || !ids.length || !ids.every(Number.isInteger)) {
      throw new SourceFormatError('Top stories is not a list of IDs');
    }
    const failures = [];
    const stories = await mapLimit(ids.slice(0, LIMIT), 6, async (id) => {
      try {
        const item = await readJson(fetchImpl, `${API}/item/${id}.json`);
        if (!item?.title) throw new SourceFormatError('Story has no title');
        return item;
      } catch (error) {
        failures.push(error);
        return null;
      }
    });
    const signals = stories.filter(Boolean).map((item) => makeSignal(SOURCE, now, {
      title: item.title,
      url: item.url ?? `https://news.ycombinator.com/item?id=${item.id}`,
      metric: 'score',
      value: item.score,
    }));
    return { signals, warnings: failures.length ? [failureWarning(SOURCE, failures[0], `${failures.length} stories skipped`)] : [] };
  } catch (error) {
    return { signals: [], warnings: [failureWarning(SOURCE, error)] };
  }
}
