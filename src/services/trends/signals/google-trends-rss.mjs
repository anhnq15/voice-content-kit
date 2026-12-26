import { extractBlocks, extractTag, parseFeedXml, stripHtmlToText } from '../../rss.mjs';
import { SourceFormatError, failureWarning, makeSignal, readBody } from './shared.mjs';

const SOURCE = 'google-trends-rss';

/** "2,000+", "2.000+" and "200K+" become plain numbers. */
function approximate(raw) {
  const match = raw.trim().match(/^([\d.,\s]+?)\s*([KM])?\+?$/i);
  if (!match) return null;
  const unit = match[2]?.toUpperCase();
  if (unit) return Number.parseFloat(match[1].replace(',', '.')) * (unit === 'K' ? 1_000 : 1_000_000);
  return Number.parseInt(match[1].replace(/\D/g, ''), 10);
}

export async function collect({ config, fetchImpl, now }) {
  try {
    const { body } = await readBody(fetchImpl, `https://trends.google.com/trending/rss?geo=${config.geo}`);
    let feed;
    try {
      feed = parseFeedXml(body);
    } catch {
      throw new SourceFormatError('Response is not an RSS feed');
    }
    const signals = feed.format === 'rss' ? extractBlocks(body, 'item').flatMap((item) => {
      const title = stripHtmlToText(extractTag(item, 'title'));
      return title ? [makeSignal(SOURCE, now, {
        title,
        url: extractTag(item, 'ht:news_item_url'),
        metric: 'approx_traffic',
        value: approximate(extractTag(item, 'ht:approx_traffic')),
      })] : [];
    }) : [];
    if (!signals.length) throw new SourceFormatError('Feed has no trend items');
    return { signals, warnings: [] };
  } catch (error) {
    return { signals: [], warnings: [failureWarning(SOURCE, error)] };
  }
}
