// Facts of a source: what type a source is, how many facts it holds, and whether a piece of
// evidence is really copied from it. Counting never uses a dictionary, so it can only undercount.
import { isComparison, parseComparison } from './compare-editorial.mjs';
import { parseDigest } from './digest.mjs';
import { readmeSections, shellCommand, stripShellPrompt } from './trending-editorial.mjs';

const WORD_CHAR = /[\p{L}\p{N}]/u;
const wordsOf = (text) => String(text ?? '').split(/\s+/u).filter((token) => WORD_CHAR.test(token));
/** A word is a whitespace-separated token with at least one letter or digit. */
export const countWords = (text) => wordsOf(text).length;

/** A few full articles about one topic in the layout of a digest. */
export const isTrendTopic = (source) => String(source?.sourceKey ?? '').startsWith('trend-topic:');

/** `topic`, `digest`, `compare`, `repo`, `cve` or `article`; the first match wins. */
export function contentSourceType(source) {
  const collector = source?.collector ?? source?.provenance?.collector;
  if (source?.kind === 'topic') return 'topic';
  if (isTrendTopic(source)) return 'article';
  if (collector === 'weekly' || Array.isArray(source?.provenance?.items)) return 'digest';
  if (isComparison(source)) return 'compare';
  if (collector === 'github-trending') return 'repo';
  if (collector === 'cve') return 'cve';
  return 'article';
}

// ------------------------------------------------------------- sentences ----

// No split after these, or after one capital letter. Lowercase entries also match capitalized.
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'etc', 'vs', 'approx', 'no', 'v', 'Inc', 'Ltd', 'Corp', 'Co', 'Mr', 'Mrs', 'Ms',
  'Dr', 'Prof', 'St', 'Jr', 'Sr', 'Fig', 'al', 'U.S', 'TP', 'TS', 'ThS', 'PGS', 'GS', 'BS', 'KS', 'Q', 'P']);

function isAbbreviation(before) {
  // Abbreviations are short; searching a very long word from each of its letters would take seconds.
  const token = before.slice(-40).match(/\S+$/u)?.[0].replace(/^[^\p{L}\p{N}]+/u, '') ?? '';
  return [token, token.split('.').at(-1)].some((word) => /^\p{Lu}$/u.test(word) || ABBREVIATIONS.has(word)
    || ABBREVIATIONS.has(word.charAt(0).toLowerCase() + word.slice(1)));
}

/** Split a paragraph at . ! ? or … when whitespace and a letter or digit follow. English and Vietnamese share the rule. */
export function splitSentences(paragraph) {
  const text = String(paragraph ?? '').trim();
  const sentences = [];
  let start = 0;
  for (const match of text.matchAll(/(?<![.!?…])([.!?…]+)[\p{Pe}\p{Pf}"'”’`*_]*\s+(?=[\p{Ps}\p{Pi}"'“‘`*_]*[\p{L}\p{N}])/gu)) {
    if (match[1] === '.' && isAbbreviation(text.slice(start, match.index))) continue;
    const end = match.index + match[0].length;
    sentences.push(text.slice(start, end).trim());
    start = end;
  }
  const rest = text.slice(start).trim();
  if (rest) sentences.push(rest);
  return sentences;
}

// --------------------------------------------------------------- article ----

const NOT_NAMES = new Set(['AI', 'API', 'IT', 'OK', 'TV', 'PC', 'UI', 'UX', 'ID', 'FAQ', 'CEO', 'CTO', 'I', 'A',
  'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday',
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);
const REFERENCES_LINE = /^\s*(?:#{1,6}\s*)?(?:nguồn(?:\s+trích\s+dẫn)?|references?|sources?)\s*:?\s*$/iu;
const METADATA_LINE = /^\s*(?:Published \(UTC\)|Source|URL|Feed|Window \(UTC\)|Reference Time \(UTC\)):/u;
const HEADING_LINE = /^\s{0,3}#{1,6}(?:\s|$)/u;
const RULER_LINE = /^[\s|:=_*+-]+$/u;
const LIST_MARKER = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/u;
// A backtick fence has no other backtick in its line: ```npm i foo``` is inline code.
const FENCE = /^\s*(`{3,}(?![^\n]*`)|~{3,})/u;
const isCommand = (line) => shellCommand.test(stripShellPrompt(line));

/** Whether the source shows a shell command: a line of its own or inline code. */
export const hasCommands = (text) => String(text ?? '').split('\n')
  .some((line) => isCommand(line) || Array.from(line.matchAll(/`([^`]+)`/gu)).some(([, code]) => isCommand(code)));

// Bounded, because every collected page is counted and unclosed marks would be searched to the end each time.
const stripMarkup = (text) => text
  .replace(/!?\[([^\]]{0,1000})\]\([^)]{0,2000}\)/gu, '$1')
  .replace(/<!--[\s\S]{0,2000}?-->|<\/?[a-z][^<>]*>/giu, ' ')
  .replace(/\bhttps?:\/\/\S+|\bwww\.\S+/giu, ' ')
  .replace(/\s+/gu, ' ').trim();

function hasName(sentence) {
  const tokens = wordsOf(sentence).map((word) => word.match(/[\p{L}\p{M}\p{N}]+/gu) ?? []);
  const long = tokens.flat().filter((token) => Array.from(token).length >= 4);
  const title = long.length > 0 && long.filter((token) => /^\p{Lu}/u.test(token)).length >= long.length * 0.7;
  return tokens.some((parts, index) => parts.some((token) => {
    if (NOT_NAMES.has(token) || (/^\p{Lu}+s$/u.test(token) && NOT_NAMES.has(token.slice(0, -1)))) return false;
    if (/^\p{Lu}{2,}$/u.test(token) || /^.+\p{Lu}/u.test(token)) return true;
    return index > 0 && !title && /^\p{Lu}/u.test(token);
  }));
}

function isFact(raw) {
  const sentence = stripMarkup(raw);
  if (countWords(sentence) < 5) return false;
  return /\p{Nd}/u.test(sentence) || hasName(sentence)
    || Array.from(sentence.matchAll(/`([^`]+)`/gu)).some(([, code]) => isCommand(code));
}

/**
 * The raw sentences and commands of an article that count as facts, without near repeats. A text that holds
 * several articles as items is read item by item, without the item titles.
 */
function articleFacts(text) {
  const digest = parseDigest(text);
  const parts = digest ? [digest.header, ...digest.items.map(({ meta, body }) => [...meta.slice(1), '', body].join('\n'))] : [text];
  return withoutRepeats(parts.flatMap(factCandidates));
}

function factCandidates(text) {
  const candidates = [];
  let paragraph = '';
  let fence = '';
  const flush = () => {
    if (paragraph) candidates.push(...splitSentences(paragraph).filter(isFact));
    paragraph = '';
  };
  for (const line of String(text ?? '').normalize('NFC').split(/\r?\n/u)) {
    const marker = line.match(FENCE)?.[1];
    if (marker && (!fence || marker.startsWith(fence))) {
      flush();
      fence = fence ? '' : marker;
      continue;
    }
    if (isCommand(line)) {
      flush();
      candidates.push(stripShellPrompt(line));
      continue;
    }
    if (fence) continue;
    if (REFERENCES_LINE.test(line)) break;
    if (!line.trim() || HEADING_LINE.test(line) || RULER_LINE.test(line) || METADATA_LINE.test(line)) {
      flush();
      continue;
    }
    // A list item, quote line or table row starts a paragraph of its own.
    if (/^\s*[>|]/u.test(line) || LIST_MARKER.test(line)) flush();
    const content = line.replace(/^(?:\s*>)+\s?/u, '').replace(LIST_MARKER, '').trim();
    paragraph = paragraph ? `${paragraph} ${content}` : content;
  }
  flush();
  return candidates;
}

const SAME_FACT = 0.8;

/** Drop a fact whose words have a Jaccard similarity of 0.8 or more to an earlier one. */
function withoutRepeats(candidates) {
  const sets = candidates.map((fact) => new Set(stripMarkup(fact).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? []));
  const uses = new Map();
  for (const set of sets) for (const word of set) uses.set(word, (uses.get(word) ?? 0) + 1);
  // Two sets this similar share one of their rarest words, so only the facts filed under those are compared.
  const filed = new Map();
  return candidates.filter((_, index) => {
    const set = sets[index];
    const rarest = [...set].sort((a, b) => uses.get(a) - uses.get(b) || (a < b ? -1 : 1))
      .slice(0, set.size - Math.ceil(set.size * SAME_FACT) + 1);
    const similar = (other) => {
      let shared = 0;
      for (const word of set) if (other.has(word)) shared += 1;
      return shared >= (set.size + other.size - shared) * SAME_FACT;
    };
    if (rarest.some((word) => filed.get(word)?.some(similar))) return false;
    for (const word of rarest) {
      if (!filed.has(word)) filed.set(word, []);
      filed.get(word).push(set);
    }
    return true;
  });
}

// ------------------------------------------------------ repo, cve, digest ----

const SKIPPED_SECTION = /license|contributing|acknowledge?ments|credits|sponsors|contents|changelog|code of conduct|star history|support|mục lục|giấy phép|đóng góp/iu;

function repoFacts(text, sections) {
  return (sections ?? readmeSections(String(text ?? ''))).filter((section) => {
    const lines = section.normalize('NFC').split('\n');
    if (HEADING_LINE.test(lines[0]) && SKIPPED_SECTION.test(lines[0])) return false;
    if (lines.some(isCommand)) return true;
    const body = lines.filter((line) => !HEADING_LINE.test(line)).join('\n')
      .replace(/\[!\[[^\]]*\]\([^)]*\)\](?:\([^)]*\)|\[[^\]]*\])?/gu, ' ')
      .replace(/!\[[^\]]*\](?:\([^)]*\)|\[[^\]]*\])/gu, ' ');
    return countWords(stripMarkup(body)) >= 8;
  });
}

const MAX_FACTS_PER_SIDE = 5;

/** `sections` holds the README sections of each side. Both sides have the same cap, so a long README cannot fill the script. */
function compareFacts(text, sections) {
  const sides = sections ?? parseComparison(text)?.sides.map(({ readme }) => readmeSections(readme)) ?? [];
  return sides.flatMap((side) => repoFacts('', side).slice(0, MAX_FACTS_PER_SIDE));
}

/** Product of an affected entry: the text before the first version. */
function productName(entry) {
  const tokens = entry.split(/\s+/u);
  const version = tokens.findIndex((token) => /^(?:[<>=]|v?\d)/iu.test(token));
  return (version > 0 ? tokens.slice(0, version).join(' ') : entry).replace(/[\s,;:(]+$/u, '').toLowerCase();
}

/** Facts of the text that formatCveSnapshotText writes. Placeholder lines do not count. */
function cveFacts(text) {
  const facts = [];
  const products = new Set();
  const once = new Set();
  const add = (key, line) => {
    if (once.has(key)) return;
    once.add(key);
    facts.push(line);
  };
  let section = '';
  for (const raw of String(text ?? '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('## ')) {
      section = line.slice(3);
    } else if (!section) {
      if (/^Severity:.*CVSS\s*\d/iu.test(line)) add('severity', line);
      else if (/^Known Exploited\b/iu.test(line)) add('exploited', line);
    } else if (section.startsWith('Impact Summary')) {
      if (!line.startsWith('Pending verification from approved advisory sources')) add('impact', line);
    } else if (section.startsWith('Affected Products')) {
      const entry = line.replace(/^-\s*/u, '');
      if (!entry || entry.startsWith('Not specified in approved advisories')) continue;
      const product = productName(entry);
      if (!products.has(product)) facts.push(line);
      products.add(product);
    } else if (section.startsWith('Defensive Guidance')) {
      if (!line.startsWith('- Missing verified remediation advisory URL')) add('remediation', line);
    }
  }
  return facts;
}

function digestFacts(text) {
  const lines = String(text ?? '').split('\n');
  const starts = lines.flatMap((line, index) => (
    /^\d+\. \S/u.test(line) && /^\s*- Published \(UTC\):/u.test(lines[index + 1] ?? '') ? [index] : []));
  return starts.map((start, index) => lines.slice(start, starts[index + 1]).join('\n').trim());
}

/** The facts themselves, in source order; null for a topic. A digest item or README section is one fact with all its lines. */
export function contentFacts({ sourceType, text, sections }) {
  if (sourceType === 'topic') return null;
  if (sourceType === 'compare') return compareFacts(text, sections);
  if (sourceType === 'repo') return repoFacts(text, sections);
  if (sourceType === 'cve') return cveFacts(text);
  if (sourceType === 'digest') return digestFacts(text);
  return articleFacts(text);
}

/** How many facts a text holds; null for a topic. Used on the full text and on the source window of a prompt. */
export function countContentUnits(input) {
  return contentFacts(input)?.length ?? null;
}

// -------------------------------------------------------------- evidence ----

export function normalizeEvidence(text) {
  return String(text ?? '').normalize('NFKC').replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/gu, '')
    .replace(/^(?:[^\S\n]*(?:#{1,6}[^\S\n]|>|(?:[-*+•]|\d{1,3}[.)])[^\S\n]))+/gmu, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/giu, ' ')
    .replace(/["'`*_~\u2018-\u201f\u00ab\u00bb\u2039\u203a\u2032\u2033]/gu, '')
    .replace(/[\p{Pd}\u2212]/gu, '-').replace(/\|/gu, ' ')
    .replace(/\s+/gu, ' ').trim().toLowerCase();
}

const trimPunctuation = (text) => text.replace(/^[\p{P}\s]+|[\p{P}\s]+$/gu, '');
const isWordChar = (char) => char !== undefined && /[\p{L}\p{M}\p{N}]/u.test(char);
const isDigit = (char) => char !== undefined && /\p{Nd}/u.test(char);

/** First occurrence of `needle` that starts and ends at a word boundary. A decimal number counts as one word. */
function findWhole(needle, haystack) {
  for (let start = haystack.indexOf(needle); start >= 0; start = haystack.indexOf(needle, start + 1)) {
    const end = start + needle.length;
    const before = haystack[start - 1];
    const after = haystack[end];
    const cutsWord = (isWordChar(before) && isWordChar(needle[0])) || (isWordChar(after) && isWordChar(needle.at(-1)));
    const cutsNumber = (/[.,]/u.test(after ?? '') && isDigit(haystack[end + 1]) && isDigit(needle.at(-1)))
      || (/[.,]/u.test(before ?? '') && isDigit(haystack[start - 2]) && isDigit(needle[0]));
    if (!cutsWord && !cutsNumber) return { start, end };
  }
  return null;
}

/**
 * Where `evidence` stands in `window`, as { start, end } of the normalized window, or `too_short`
 * (under 6 words) or `not_found`. There is no fuzzy match. A CVE fact is one short line, so for
 * `cve` 2 to 5 words are enough when they equal a whole line. Evidence that is a whole CVE line stands at
 * that line, even when an earlier line holds the same words.
 */
export function matchEvidence(evidence, window, { sourceType } = {}) {
  const needle = trimPunctuation(normalizeEvidence(evidence));
  const size = countWords(needle);
  const text = normalizeEvidence(window);
  if (sourceType === 'cve' && size >= 2) {
    const lines = String(window).split('\n');
    const index = lines.findIndex((line) => trimPunctuation(normalizeEvidence(line)) === needle);
    const start = index < 0 ? -1 : text.indexOf(needle, normalizeEvidence(lines.slice(0, index).join('\n')).length);
    if (start >= 0) return { start, end: start + needle.length };
  }
  return size < 6 ? 'too_short' : findWhole(needle, text) ?? 'not_found';
}

/** Words two matched spans share, as a part of the shorter one. */
export function evidenceOverlap(a, b, window) {
  const text = normalizeEvidence(window);
  const size = ({ start, end }) => (end > start ? countWords(text.slice(start, end)) : 0);
  const shared = size({ start: Math.max(a.start, b.start), end: Math.min(a.end, b.end) });
  return shared / Math.max(1, Math.min(size(a), size(b)));
}
