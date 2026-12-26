import { parseCount } from '../../legacy-slides.mjs';
import { extractBlocks, extractTag, parseFeedXml, stripHtmlToText } from '../../rss.mjs';
import { SourceFormatError, failureWarning, makeSignal, readBody } from './shared.mjs';

const SOURCE = 'google-trends-rss';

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
        // parseCount reads "," as the thousands mark; Google may write "." there too.
        value: parseCount(extractTag(item, 'ht:approx_traffic').replace(/\.(?=\d{3}(?!\d|\s*[kmb]))/gi, '')),
      })] : [];
    }) : [];
    if (!signals.length) throw new SourceFormatError('Feed has no trend items');
    return { signals, warnings: [] };
  } catch (error) {
    return { signals: [], warnings: [failureWarning(SOURCE, error)] };
  }
}
