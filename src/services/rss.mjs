const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text) {
  return text.replace(/&(?:#x([0-9a-fA-F]+)|#([0-9]+)|([a-zA-Z]+));/g, (match, hex, dec, name) => {
    if (hex) {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    if (dec) {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return Object.hasOwn(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : match;
  });
}

function unwrapXmlValue(raw) {
  if (!raw) return '';
  let value = raw.trim();
  if (value.includes('<![CDATA[')) {
    value = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner) => inner);
  } else {
    value = decodeEntities(value);
  }
  return value.trim();
}

export function stripHtmlToText(input) {
  if (!input) return '';
  let text = String(input)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|blockquote|pre|tr|section|article)>/gi, '\n\n')
    .replace(/<[^>]+>/g, ' ');
  text = decodeEntities(text);
  text = text
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n[ \t]+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return text;
}

function escapeTagName(tag) {
  return tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractTag(block, tagName) {
  const escaped = escapeTagName(tagName);
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'i');
  const match = block.match(re);
  return match ? unwrapXmlValue(match[1]) : '';
}

export function extractBlocks(xml, tagName) {
  const escaped = escapeTagName(tagName);
  const re = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
  const results = [];
  let match;
  while ((match = re.exec(xml)) !== null) {
    results.push(match[1]);
  }
  return results;
}

function parseAttributes(attrText) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = re.exec(attrText)) !== null) {
    attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function extractAtomLink(block) {
  const re = /<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi;
  let fallback = '';
  let match;
  while ((match = re.exec(block)) !== null) {
    const attrs = parseAttributes(match[1] ?? '');
    const href = (attrs.href ?? unwrapXmlValue(match[2] ?? '')).trim();
    if (!href) continue;
    const rel = (attrs.rel ?? 'alternate').toLowerCase();
    if (rel === 'alternate') return href;
    if (!fallback) fallback = href;
  }
  return fallback;
}

function parseRssItems(xml) {
  const channelMatch = xml.match(/<channel(?:\s[^>]*)?>([\s\S]*?)<\/channel>/i);
  const channelBody = channelMatch ? channelMatch[1] : xml;
  const headerOnly = channelBody.replace(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi, '');
  const title = stripHtmlToText(extractTag(headerOnly, 'title'));
  const link = extractTag(headerOnly, 'link');
  const items = extractBlocks(channelBody, 'item').map((block) => {
    const itemTitle = stripHtmlToText(extractTag(block, 'title'));
    const rawLink = extractTag(block, 'link');
    const guid = extractTag(block, 'guid');
    const publishedAt = extractTag(block, 'pubDate') || extractTag(block, 'dc:date') || null;
    const encoded = extractTag(block, 'content:encoded');
    const description = extractTag(block, 'description');
    const encodedText = stripHtmlToText(encoded);
    const descriptionText = stripHtmlToText(description);
    const snippet = encodedText.length >= descriptionText.length ? encodedText : descriptionText;
    const itemLink = rawLink || (/^https?:\/\//i.test(guid) ? guid : '');
    return {
      title: itemTitle,
      link: itemLink,
      guid: guid || itemLink || '',
      publishedAt,
      snippet,
    };
  });
  return { format: 'rss', title, link, items };
}

function parseAtomEntries(xml) {
  const feedMatch = xml.match(/<feed(?:\s[^>]*)?>([\s\S]*?)<\/feed>/i);
  const feedBody = feedMatch ? feedMatch[1] : xml;
  const headerOnly = feedBody.replace(/<entry(?:\s[^>]*)?>[\s\S]*?<\/entry>/gi, '');
  const title = stripHtmlToText(extractTag(headerOnly, 'title'));
  const link = extractAtomLink(headerOnly);
  const items = extractBlocks(feedBody, 'entry').map((block) => {
    const itemTitle = stripHtmlToText(extractTag(block, 'title'));
    const itemLink = extractAtomLink(block);
    const guid = extractTag(block, 'id') || itemLink || '';
    const publishedAt = extractTag(block, 'updated') || extractTag(block, 'published') || null;
    const content = extractTag(block, 'content');
    const summary = extractTag(block, 'summary');
    const contentText = stripHtmlToText(content);
    const summaryText = stripHtmlToText(summary);
    const snippet = contentText.length >= summaryText.length ? contentText : summaryText;
    return {
      title: itemTitle,
      link: itemLink,
      guid,
      publishedAt,
      snippet,
    };
  });
  return { format: 'atom', title, link, items };
}

export function parseFeedXml(xmlText) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error('RSS/Atom feed is empty');
  }
  const trimmed = xmlText.replace(/^\uFEFF/, '').trim();
  if (/<rss\b/i.test(trimmed) || /<channel\b/i.test(trimmed) || /<rdf:RDF\b/i.test(trimmed)) {
    return parseRssItems(trimmed);
  }
  if (/<feed\b/i.test(trimmed)) {
    return parseAtomEntries(trimmed);
  }
  throw new Error('Input is not a valid RSS or Atom XML feed');
}

export function matchRssItem(items, targetUrl, canonicalize = (u) => u) {
  if (!Array.isArray(items) || !items.length || !targetUrl) return null;
  let targetCanonical;
  try {
    targetCanonical = canonicalize(targetUrl);
  } catch {
    targetCanonical = targetUrl;
  }
  for (const item of items) {
    if (item.link) {
      try {
        if (canonicalize(item.link) === targetCanonical) return item;
      } catch {
        if (item.link === targetUrl) return item;
      }
    }
    if (item.guid && item.guid === targetUrl) return item;
  }
  return null;
}
