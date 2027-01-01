// The text of a digest: one snapshot that holds several ranked items. The same file writes the text,
// reads it back, and cuts it for a prompt so that every item keeps an equal share.
import { normalizeSourceText } from './source.mjs';

const MAX_BODY_CHARS = 6000;
const MIN_BODY_SHARE = 120;

const ITEM_LINE = /^(\d+)\. \S/u;
const PUBLISHED_LINE = /^\s*- Published \(UTC\):/u;
const SUMMARY = '   - Summary: ';
const SUMMARY_LINE = /^\s*- Summary: /u;
const LINK_LINE = /^\s*- (?:URL|Feed): /u;

const codePoints = (text) => Array.from(text);
const oneLine = (text) => normalizeSourceText(text).replace(/\s*\n\s*/gu, ' ');
const startsItem = (lines, index) => ITEM_LINE.test(lines[index]) && PUBLISHED_LINE.test(lines[index + 1] ?? '');

/** At most `limit` characters: up to the last sentence end in the second half, or else up to a space. */
export function cutText(text, limit) {
  const points = codePoints(text);
  if (points.length <= limit) return text;
  // One more character shows whether the last sentence or word is complete.
  const head = points.slice(0, limit + 1).join('');
  const half = points.slice(0, Math.floor(limit / 2)).join('').length;
  let end = 0;
  for (const match of head.matchAll(/[.!?…]["'”’»)\]*_`]*(?=\s)/gu)) end = match.index + match[0].length;
  if (end <= half) end = head.search(/\s\S*$/u);
  return (end > half ? head.slice(0, end) : points.slice(0, limit).join('')).trimEnd();
}

/** An article line in the shape of an item gets a space, so it cannot add an item to the digest. */
function storedBody(raw) {
  const lines = cutText(normalizeSourceText(raw), MAX_BODY_CHARS).split('\n');
  return lines.map((line, index) => (index > 0 && startsItem(lines, index) ? ` ${line}` : line)).join('\n');
}

/** `heading` and every line of `meta` and `facts` are complete lines. `items[]` is { title, publishedAt, facts, body }. */
export function formatDigest({ heading, meta = [], items }) {
  if (!items.length) return '';
  const lines = [oneLine(heading), ...meta.map(oneLine), '', `## Selected Items (${items.length})`];
  items.forEach(({ title, publishedAt, facts = [], body }, index) => {
    lines.push(`${index + 1}. ${oneLine(title)}`, `   - Published (UTC): ${publishedAt ?? 'unknown'}`,
      ...facts.map((fact) => `   - ${oneLine(fact)}`));
    const text = storedBody(body);
    if (text) lines.push(SUMMARY + text);
    lines.push('');
  });
  return normalizeSourceText(lines.join('\n'));
}

/**
 * { header, items: [{ meta, body }] }, or null when the text has no item. `meta` holds the lines of an item
 * from its title to its last fact; `body` is the text after `Summary:`.
 */
export function parseDigest(text) {
  const lines = String(text ?? '').split('\n');
  const starts = [];
  for (const index of lines.keys()) {
    if (startsItem(lines, index) && Number(lines[index].match(ITEM_LINE)[1]) === starts.length + 1) starts.push(index);
  }
  if (!starts.length) return null;
  return {
    header: lines.slice(0, starts[0]).join('\n').trimEnd(),
    items: starts.map((start, index) => {
      const block = lines.slice(start, starts[index + 1]);
      const summary = block.findIndex((line) => SUMMARY_LINE.test(line));
      return {
        meta: (summary < 0 ? block : block.slice(0, summary)).filter((line) => line.trim()),
        body: summary < 0 ? '' : block.slice(summary).join('\n').replace(SUMMARY_LINE, '').trim(),
      };
    }),
  };
}

/** Equal shares of `space`; what a short body leaves goes to the others. Null when a cut body would get too little. */
function shareSpace(sizes, space) {
  if (space < 0) return null;
  const shares = [];
  let left = space;
  const order = sizes.map((size, index) => ({ size, index })).sort((a, b) => a.size - b.size);
  for (const [position, { size, index }] of order.entries()) {
    const share = Math.floor(left / (order.length - position));
    if (size > share && share < MIN_BODY_SHARE) return null;
    shares[index] = Math.min(size, share);
    left -= shares[index];
  }
  return shares;
}

const writeItems = (header, items) => [header, ...items.map(({ meta, body }) => [
  ...meta, ...(body ? [SUMMARY + body] : []), ''].join('\n'))].join('\n').trimEnd();

/**
 * The part of a digest that fits into `capacity` characters, or null when it is not a digest or not even the
 * first item fits. Links go first, then every body is cut to an equal share, then items are left out from the
 * end. `items` is the number of items kept.
 */
export function selectDigestEvidence(text, capacity) {
  const digest = parseDigest(text);
  if (!digest) return null;
  const total = codePoints(text).length;
  if (total <= capacity) return { included: text, omitted: 0, items: digest.items.length };
  const items = digest.items.map(({ meta, body }) => ({ meta: meta.filter((line) => !LINK_LINE.test(line)), body }));
  const sizes = items.map(({ body }) => codePoints(body).length);
  for (let count = items.length; count > 0; count--) {
    const kept = items.slice(0, count);
    const bodies = codePoints(kept.map(({ body }) => body).join('')).length;
    const shares = shareSpace(sizes.slice(0, count), capacity - (codePoints(writeItems(digest.header, kept)).length - bodies));
    if (!shares) continue;
    const included = writeItems(digest.header, kept.map(({ meta, body }, index) => ({ meta, body: cutText(body, shares[index]) })));
    return { included, omitted: total - codePoints(included).length, items: count };
  }
  return null;
}
