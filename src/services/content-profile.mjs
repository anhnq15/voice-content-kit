// What a source is good for: its kinds, best fit first, and the signals they come from.
// Rules only. Nothing here calls the AI or the network.
import { COMPARE_KEY_PREFIX } from './compare-editorial.mjs';
import { contentSourceType, countContentUnits, countWords, isTrendTopic, splitSentences } from './content-units.mjs';
import { shellCommand, stripShellPrompt, withoutShellComment } from './trending-editorial.mjs';

/** Rises when a rule changes the kinds of an existing snapshot. */
export const PROFILE_VERSION = 1;
/** Same list as `bestFor` in template.v1.schema.json. */
export const CONTENT_KINDS = Object.freeze(['repo-intro', 'repo-howto', 'repo-compare', 'compare', 'news-brief', 'news-data',
  'news-explainer', 'cve-alert', 'cve-digest', 'weekly-digest']);

const MIN_FIGURES = 3;
const MIN_CAUSE_WORDS = 300;
const MIN_CAUSE_SENTENCES = 3;
const SHORT_BODY_WORDS = 120;

/** `phrases` as whole words, in any case. */
const phrase = (phrases, before = '(?<![\\p{L}\\p{M}\\p{N}])') => new RegExp(`${before}(?:${phrases})(?![\\p{L}\\p{M}\\p{N}])`, 'iu');

// ---------------------------------------------------------------- body ----

const METADATA_LINE = /^\s*(?:[-*+]\s+)?(?:Published \(UTC\)|Source|URL|Feed|Window \(UTC\)|Reference Time \(UTC\)):/u;
// A backtick fence has no other backtick in its line: ```npm i foo``` is inline code.
const FENCE = /^\s*(`{3,}(?![^\n]*`)|~{3,})\s*(\S*)/u;

/** The lines outside and the blocks inside code fences. */
function splitFences(text) {
  const outside = [];
  const blocks = [];
  let block = null;
  for (const line of text.split(/\r?\n/u)) {
    const fence = line.match(FENCE);
    if (block) {
      if (fence?.[1].startsWith(block.marker)) block = null;
      else block.lines.push(line);
    } else if (fence) {
      // `after` is the number of outside lines before the block.
      block = { marker: fence[1], label: fence[2].toLowerCase(), lines: [], after: outside.length };
      blocks.push(block);
    } else {
      outside.push(line);
    }
  }
  return { outside, blocks };
}

// ------------------------------------------------------------- figures ----

const NOT_FIGURES = /\bhttps?:\/\/\S+|\bwww\.\S+|`[^`\n]+`|\bCVE-\d{4}-\d{4,}\b|\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z?)?\b/giu;
// A number that is not the tail of a name or version, such as S27, GPT-5 or v1.20.
const NUMBER = /([$€£¥][^\S\n]*)?(?<![\p{L}\p{M}\p{N}_]|[\p{L}\p{M}][-.]|\p{Nd}[.,])\p{Nd}+(?:[.,]\p{Nd}+)*/gu;
const END = '(?![\\p{L}\\p{M}\\p{N}])';
const WORD_UNITS = new RegExp(`^[^\\S\\n]*(?:[%‰]|(?:${[
  'thousand|million|billion|trillion|nghìn|ngàn|triệu|tỷ|tỉ',
  'percent|phần trăm|times|lần|x',
  'dollars?|euros?|pounds?|yen|yuan|cents?|usd|eur|gbp|jpy|cny|krw|vnd|vnđ|đồng|đô la|đô|đ|nhân dân tệ|bảng anh',
  '[kmgtp]i?b',
].join('|')})${END})`, 'iu');
// Case matters here: 5 M is five million, 5 m is not.
const SYMBOL_UNITS = new RegExp(`^[^\\S\\n]*(?:[KkMB]|ms|nm|[kMG]Hz|[kMGT]?Wh?|km|kg|mAh)${END}`, 'u');
const GROUPS = new RegExp(`^[^\\S\\n]*(?:${[
  'users?|people|customers?|compan(?:y|ies)|devices?|jobs?|tokens?',
  'người dùng|người|khách hàng|khách|công ty|doanh nghiệp|thiết bị|việc làm',
].join('|')})${END}`, 'iu');
const SEPARATED = /^[1-9]\d{0,2}([.,])\d{3}(?:\1\d{3})*$/u;
const LONG = /^\d{5,}(?:[.,]\d+)?$/u;
const YEAR = /^(?:19|20)\d{2}$/u;

/** Distinct figures: amounts, shares and measures. Years, versions and product numbers do not count. */
function countFigures(body) {
  const text = body.replace(NOT_FIGURES, ' ');
  const figures = new Set();
  for (const match of text.matchAll(NUMBER)) {
    const currency = match[1] ?? '';
    const number = match[0].slice(currency.length);
    const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 40);
    const unit = (rest.match(WORD_UNITS) ?? rest.match(SYMBOL_UNITS)
      // "Năm 2026 người dùng" and "in 2026 people" name a year, not a group of 2,026.
      ?? (YEAR.test(number) ? null : rest.match(GROUPS)))?.[0] ?? '';
    if (currency || unit || SEPARATED.test(number) || LONG.test(number)) {
      figures.add(`${currency}${number}${unit}`.replace(/\s+/gu, '').toLowerCase());
    }
  }
  return figures.size;
}

// ------------------------------------------------------------ commands ----

const INSTALL = /^(?:npm (?:i|install)|pnpm (?:add|install)|yarn (?:add|install)|uv (?:add|sync|pip install|tool install)|pipx? install|cargo install|git clone|(?:claude|copilot) plugin install|gemini skills install)(?=\s|$)/u;
const PIPED_INSTALL = /^curl\s.*\|\s*(?:sudo\s+)?(?:\S*\/)?(?:ba|z|da)?sh\b/u;
const INSTALL_AND_RUN = /^(?:npx|uvx|docker (?:run|compose))\s/u;
const SHELL_LABELS = new Set(['', 'sh', 'bash', 'shell', 'zsh', 'console', 'shell-session']);
const NOT_COMMANDS = /^(?:#|(?:cd|export|source|mkdir)(?=\s|$))/u;
const PROMPT = /^\s*\$\s/u;
const isInstall = (line) => INSTALL.test(line) || PIPED_INSTALL.test(line.slice(0, 2000));

function findCommands({ outside, blocks }) {
  const found = { install: new Set(), run: new Set() };
  /** Notes a documented command; tells whether it installs something. */
  const note = (raw) => {
    const line = stripShellPrompt(raw);
    if (!shellCommand.test(line)) return false;
    const both = INSTALL_AND_RUN.test(line);
    const install = both || isInstall(line);
    if (install) found.install.add(withoutShellComment(line));
    if (both || !install) found.run.add(withoutShellComment(line));
    return install;
  };
  let installLine = Infinity;
  outside.forEach((line, index) => {
    const codes = Array.from(line.matchAll(/`([^`]+)`/gu), ([, code]) => code);
    if ([line, ...codes].map(note).includes(true)) installLine = Math.min(installLine, index);
  });
  let installedEarlier = false;
  for (const { label, lines, after } of blocks) {
    // A command continued with a backslash is one command.
    const commands = lines.join('\n').replace(/\\\n\s*/gu, ' ').split('\n');
    const earlier = installedEarlier || installLine < after;
    // Usage often has a block of its own after the install block. There, output and plain text must not pass for
    // commands: a block with prompts counts only the prompted lines, and one without a label needs prompts.
    const prompted = earlier && commands.some((raw) => PROMPT.test(raw));
    const shell = SHELL_LABELS.has(label);
    let installed = earlier && (prompted || label !== '');
    for (const raw of commands) {
      const line = stripShellPrompt(raw);
      if (note(raw)) installed = installedEarlier = true;
      else if (prompted && !PROMPT.test(raw)) continue;
      // `foo init` after `npm install -g foo`. A bare `npm install` names no package and runs nothing.
      else if (shell && installed && line && !NOT_COMMANDS.test(line) && !isInstall(line)) found.run.add(withoutShellComment(line));
    }
  }
  return { install: [...found.install], run: [...found.run] };
}

/** `{ install, run }`: the documented commands of a text. A command that does both, such as `npx foo`, is in both lists. */
export const classifyCommands = (text) => findCommands(splitFences(String(text ?? '').normalize('NFC')));

// --------------------------------------------------------------- kinds ----

const COMPARE_TITLE = phrase('vs|versus|comparison|head-to-head|so sánh|so găng|đọ sức');
const EXPLAINER_START = phrase('how|why|what is|what are|understanding|inside', '^');
const EXPLAINER_TITLE = phrase('explained|explainer|guide to|là gì|vì sao|tại sao|như thế nào|hoạt động ra sao|giải thích|tìm hiểu|cơ chế');
const CAUSE = phrase('because|therefore|which means|this means|works by|as a result|in other words|bởi vì|vì vậy|do đó|nghĩa là|tức là|bằng cách|nhờ đó');

function titleOf(snapshot, text) {
  const given = snapshot.provenance?.title;
  const title = typeof given === 'string' && given.trim() ? given : text.split('\n').find((line) => line.trim()) ?? '';
  // Heading marks, quotes and emphasis do not hide the first word.
  return title.normalize('NFC').replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/gu, ' ').trim();
}

function countCauseSentences(body) {
  return body.split(/\n\s*\n|\n(?=\s*(?:[-*+•>|#]|\d+[.)])\s)/u)
    .flatMap((paragraph) => splitSentences(paragraph.replace(/\s+/gu, ' ')))
    .filter((sentence) => CAUSE.test(sentence)).length;
}

function articleKinds(title, body, { words, numbers }) {
  const kinds = [];
  if (COMPARE_TITLE.test(title)) kinds.push('compare');
  const explainerTitle = EXPLAINER_START.test(title) || EXPLAINER_TITLE.test(title);
  if (explainerTitle) kinds.push('news-explainer');
  if (numbers >= MIN_FIGURES) kinds.push('news-data');
  if (!explainerTitle && words >= MIN_CAUSE_WORDS && countCauseSentences(body) >= MIN_CAUSE_SENTENCES) kinds.push('news-explainer');
  if (!kinds.length || words < SHORT_BODY_WORDS) kinds.push('news-brief');
  return kinds;
}

function kindsOf(snapshot, title, body, signals) {
  const sourceKey = String(snapshot.sourceKey ?? '');
  // The source key is tested before the type, so a collector can have any name.
  if (sourceKey.startsWith(COMPARE_KEY_PREFIX)) return ['repo-compare'];
  if (sourceKey.startsWith('cve-weekly:')) return ['cve-digest'];
  if (isTrendTopic(snapshot)) return ['news-explainer', ...(signals.numbers >= MIN_FIGURES ? ['news-data'] : [])];
  if (signals.sourceType === 'repo') {
    return ['repo-intro', ...(signals.hasInstallCommand && signals.hasRunCommand ? ['repo-howto'] : [])];
  }
  if (signals.sourceType === 'cve') return ['cve-alert'];
  if (signals.sourceType === 'digest') return ['weekly-digest'];
  return articleKinds(title, body, signals);
}

/** `{ version, kinds, signals }` of a collected snapshot. Pure; `kinds` holds 1 to 4 values, the best fit first. */
export function contentProfile(snapshot) {
  const text = String(snapshot.text ?? '').normalize('NFC');
  const provenance = snapshot.provenance ?? {};
  const parts = splitFences(text);
  const body = parts.outside.filter((line) => !METADATA_LINE.test(line)).join('\n');
  const commands = findCommands(parts);
  const sourceType = contentSourceType(snapshot);
  const signals = {
    sourceType,
    contentUnits: snapshot.contentUnits !== undefined ? snapshot.contentUnits : countContentUnits({ sourceType, text: snapshot.text }),
    words: countWords(body),
    items: Array.isArray(provenance.items) ? provenance.items.length : (sourceType === 'compare' ? 2 : 1),
    numbers: countFigures(body),
    hasInstallCommand: commands.install.length > 0,
    hasRunCommand: commands.run.length > 0,
    severity: typeof provenance.severity === 'string' && provenance.severity.trim() ? provenance.severity.trim().toUpperCase() : null,
    cvssScore: Number.isFinite(provenance.cvssScore) ? provenance.cvssScore : null,
    knownExploited: Boolean(provenance.knownExploited),
  };
  return { version: PROFILE_VERSION, kinds: kindsOf(snapshot, titleOf(snapshot, text), body, signals), signals };
}

// -------------------------------------------------------------- stored ----

const count = (value) => Number.isInteger(value) && value >= 0;
const flag = (value) => typeof value === 'boolean';
const SIGNAL_SHAPES = {
  sourceType: (value) => ['digest', 'compare', 'repo', 'cve', 'article'].includes(value),
  contentUnits: (value) => value === null || count(value),
  words: count,
  items: count,
  numbers: count,
  hasInstallCommand: flag,
  hasRunCommand: flag,
  severity: (value) => value === null || typeof value === 'string',
  cvssScore: (value) => value === null || Number.isFinite(value),
  knownExploited: flag,
};

/** Whether a stored profile has the current version and shape. Signals it does not know are fine. */
function isCurrentProfile(profile) {
  const { version, kinds, signals } = profile ?? {};
  return version === PROFILE_VERSION
    && Array.isArray(kinds) && kinds.length >= 1 && kinds.length <= 4 && new Set(kinds).size === kinds.length
    && kinds.every((kind) => CONTENT_KINDS.includes(kind))
    && signals !== null && typeof signals === 'object'
    && Object.entries(SIGNAL_SHAPES).every(([key, valid]) => valid(signals[key]));
}

/** The profile stored in a snapshot, or one computed in memory when it is missing, outdated or damaged. */
export function profileOf(snapshot) {
  return isCurrentProfile(snapshot.profile)
    ? { profile: snapshot.profile, profileSource: 'snapshot' }
    : { profile: contentProfile(snapshot), profileSource: 'computed' };
}
