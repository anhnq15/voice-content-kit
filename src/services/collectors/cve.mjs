import { load } from 'cheerio';
import { CliError } from '../cli-v1.mjs';
import { parseFeedXml, stripHtmlToText } from '../rss.mjs';
import { normalizeSourceText } from '../source.mjs';
import { cutText } from '../digest.mjs';
import {
  buildExcerpt,
  compareCandidates,
  fetchFeedSource,
  isWithinUtcWindow,
  makeSnapshot,
  normalizeFeedSpecs,
  parseItemTimestamp,
  parseUtcIso,
  resolveReferenceClock,
  safeCanonicalItemUrl,
  usedSourceCheck,
  validateBoundaryPolicy,
  validateLimit,
  validateSortOrder,
  validateWindowHours,
} from './common.mjs';

const CVE_ID_RE = /\b(CVE-\d{4}-\d{4,})\b/gi;
const STRICT_CVE_ID_RE = /^CVE-\d{4}-\d{4,}$/i;

const EXPLOIT_FIELD_KEYS = new Set([
  'poc',
  'proofofconcept',
  'proof_of_concept',
  'exploit',
  'exploits',
  'exploitcode',
  'exploit_code',
  'exploiturl',
  'exploit_url',
  'exploiturls',
  'exploitsteps',
  'exploit_steps',
  'reproductionsteps',
  'reproduction_steps',
  'reprosteps',
  'repro_steps',
  'attacksteps',
  'attack_steps',
  'attackpayload',
  'attack_payload',
  'payload',
  'payloads',
  'shellcode',
  'weaponized',
  'curlcommand',
  'curl_command',
  'exploitdb',
]);

const EXPLOIT_URL_RE = /(?:exploit-db\.com|packetstormsecurity\.com|0day\.today|\/(?:poc|pocs|exploit|exploits|payload|payloads|shellcode)(?:[/?#.-]|$))/i;
const REMEDIATION_TAG_RE = /\b(?:patch|mitigation|remediation|vendor advisory|advisory|fix|release notes|workaround|security update|third party advisory)\b/i;
const REMEDIATION_LINK_HINT_RE = /\b(?:patch|mitigation|remediation|advisory|advisories|security[- ]?update|fix|upgrade|workaround|bulletin|kb\d+|release[- ]?notes)\b/i;
const UNTAGGED_NVD_NON_REMEDIATION_HOST_RE = /(?:^|\.)(?:gist\.github\.com|pastebin\.com|vuldb\.com|docs\.google\.com|drive\.google\.com|exploit-db\.com|packetstormsecurity\.com|0day\.today|wpscan\.com)$/i;
const UNTAGGED_NVD_REMEDIATION_URL_RE = /(?:\/(?:commit|commits)\/[0-9a-f]{7,}|\/pull\/\d+|\/merge_requests\/\d+|\/releases(?:\/|$)|\/security\/advisories\/|\/advisories?\/|\/errata\/|\/security[-_]?notices?\/|debian-security-announce|\/lists\/oss-security\/|\.(?:changelog|patch)(?:[?#]|$)|\b(?:changelog|release[-_ ]?notes|security[-_ ]?update|security[-_ ]?advisory|patch|mitigation|remediation|workaround|bulletin|kb\d+)\b)/i;

function isUntaggedNvdRemediationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  if (isExploitUrl(rawUrl)) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) return false;
  const host = parsed.hostname.toLowerCase();
  if (UNTAGGED_NVD_NON_REMEDIATION_HOST_RE.test(host)) return false;
  return UNTAGGED_NVD_REMEDIATION_URL_RE.test(`${parsed.pathname}${parsed.search}`);
}

// Filter rules of V28. They match English text only, except the code block, command and section rules.
const SECTION_KEYWORD = String.raw`(?:proof\s+of\s+concept|poc|exploit(?:\s+(?:code|steps|payload|script|command|demo|example))?|steps\s+to\s+reproduce|reproduction\s+steps|attack\s+(?:steps|payload|command|request|vector\s+payload)|weaponized\s+payload)`;
const MARKED_HEADING_RE = new RegExp(String.raw`^\s*#{1,6}\s*(?:\*\*|__)?(?:${SECTION_KEYWORD}|exploitation)(?![\p{L}\p{N}_])`, 'iu');
// Without `#` marks, only a colon, a spaced dash or the end of the line makes the keyword a heading.
const PLAIN_HEADING_RE = new RegExp(String.raw`^\s*(?:\*\*|__)?${SECTION_KEYWORD}(?:\*\*|__)?(?:\s*:|\s+[-–—](?:\s|$)|\s*$)`, 'iu');
const LIST_MARKER_RE = /^\s*(?:[-*+•]|\d+[.)])\s+/u;
const NUMBERED_LINE_RE = /^\s*\d+[.)]\s+/u;
const SENTENCE_BREAK_RE = /[.!?]\s+(?=[\p{L}\p{N}"'“”‘’«([{`])/gu;
const MARKDOWN_HEADING_RE = /^\s*#{1,6}\s/u;
const SENTENCE_END_RE = /[.!?:]["'”’»)\]*_`]*\s*$/u;
const ABBREVIATION_RE = /(?:^|[^\p{L}\p{N}])(?:e\.g|i\.e|etc|vs|approx|no|v|inc|ltd|corp)\.$/iu;
const INSTRUCTION_RE = new RegExp([
  String.raw`^\s*(?:(?:first|then|next|now|finally|afterwards|simply|just)\b,?\s+)*`,
  // "Craft CMS" and "Navigate CMS" are product names.
  String.raw`(?:(?:send|submit|inject|intercept|browse|insert|append|invoke|(?:craft|navigate)(?!\s+cms(?![\p{L}\p{N}_])))(?![\p{L}\p{N}_])`,
  // These verbs are often nouns ("Open redirect in…"), so the next word has to be an object.
  String.raw`|(?:upload|visit|open|replace|set|run|execute|issue|request|enter|paste|type|create|use|call|make|modify|change|log\s+in)\s+`,
  String.raw`(?:(?:an?|the|this|that|your|any|multiple|several|crafted|malicious|specially|to|as|with)(?![\p{L}\p{N}_])`,
  String.raw`|["'“”‘’«\x60]|\.{0,2}[/\\]|~/|[a-z][a-z0-9+.-]*://|www\.))`,
].join(''), 'iu');
// The instruction follows the first comma that does not separate versions or CVE IDs.
const ATTACK_GOAL_RE = /^\s*(?:(?:first|then|next|now|finally|afterwards|simply|just)\b,?\s+)*to\s+(?:exploit|reproduce|trigger)\b[^,]*(?:,\s*(?=\d|cve-)[^,]*)*,/iu;
const ATTACK_SIGNAL_RE = /\b(?:crafted|malicious|malformed|payloads?|exploits?|web\s?shells?|reverse\s+shells?|spoofed|forged|to\s+(?:bypass|gain|trigger|exploit|obtain|escalate|leak|dump|steal|overwrite|crash|hijack|take\s+over))\b/iu;
const DEFENSIVE_PURPOSE_RE = /\bto\s+(?:prevent|mitigate|block|reject|disable|restrict|avoid|protect|remediate|fix|patch|limit|deny|filter)\b/iu;
const EXPLOIT_LINE_RE = /(?:^|\s)(?:curl\s+-[a-zA-Z]|wget\s+https?:\/\/.*\|\s*(?:sh|bash)|python3?\s+-c\s+|nc\s+-e\s+|bash\s+-i\s+|\/dev\/tcp\/|msfconsole|sqlmap|(?:GET|POST|PUT|DELETE)\s+\/\S*\s+HTTP\/1\.[01]|<script\b[^>]*>alert\(|'\s*OR\s+'1'='1|;\s*DROP\s+TABLE\b)/i;

export function normalizeCveId(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (STRICT_CVE_ID_RE.test(trimmed)) return trimmed.toUpperCase();
  const match = trimmed.match(/\b(CVE-\d{4}-\d{4,})\b/i);
  return match ? match[1].toUpperCase() : null;
}

export function extractCveIds(text) {
  if (typeof text !== 'string' || !text) return [];
  const found = new Set();
  for (const match of text.matchAll(CVE_ID_RE)) {
    found.add(match[1].toUpperCase());
  }
  return [...found];
}

export function isExploitUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  return EXPLOIT_URL_RE.test(rawUrl);
}

const isSectionHeading = (line) => MARKED_HEADING_RE.test(line) || PLAIN_HEADING_RE.test(line);

/** Removes each PoC section: its heading, the text up to a blank line, and the lists that follow directly. */
function withoutExploitSections(lines) {
  const kept = [];
  for (let index = 0; index < lines.length;) {
    if (!isSectionHeading(lines[index])) {
      kept.push(lines[index++]);
      continue;
    }
    for (let next = index; next < lines.length && (next === index || LIST_MARKER_RE.test(lines[next]));) {
      index = next;
      while (index < lines.length && lines[index].trim()) index++;
      next = index;
      while (next < lines.length && !lines[next].trim()) next++;
    }
  }
  return kept;
}

/** Whether `line` continues the sentence that the line before it leaves open; `inCommand` when that sentence holds a command. */
function continuesSentence(previous, line, inCommand) {
  if (!previous?.trim() || !line.trim() || LIST_MARKER_RE.test(line)) return false;
  if (MARKDOWN_HEADING_RE.test(previous) || MARKDOWN_HEADING_RE.test(line)) return false;
  if (SENTENCE_END_RE.test(previous) && !ABBREVIATION_RE.test(previous.trimEnd())) return false;
  const lowercase = /^\s*\p{Ll}/u.test(line);
  // A command starts its own line, and ends with it unless a backslash or a lowercase word continues it.
  const command = line.match(EXPLOIT_LINE_RE);
  if (command && !line.slice(0, command.index).trim()) return false;
  if (inCommand) return lowercase || /\\\s*$/u.test(previous);
  // A capitalized instruction after a title without a period starts a new sentence.
  return lowercase || !(INSTRUCTION_RE.test(line) || ATTACK_GOAL_RE.test(line));
}

/** Joins hard-wrapped sentences, so each rule sees a whole sentence. */
function joinWrappedLines(lines) {
  const joined = [];
  let inCommand = false;
  for (const [index, line] of lines.entries()) {
    const wrapped = continuesSentence(lines[index - 1], line, inCommand);
    if (wrapped) joined[joined.length - 1] += `\n${line}`;
    else joined.push(line);
    inCommand = (wrapped && inCommand) || EXPLOIT_LINE_RE.test(line);
  }
  return joined;
}

/** Sentences of `text`, each with the whitespace after it. */
function splitSentences(text) {
  const sentences = [];
  let start = 0;
  for (const match of text.matchAll(SENTENCE_BREAK_RE)) {
    // The longest abbreviation is 6 characters; the slice keeps one more character for the word boundary.
    if (ABBREVIATION_RE.test(text.slice(Math.max(start, match.index - 7), match.index + 1))) continue;
    const end = match.index + match[0].length;
    sentences.push(text.slice(start, end));
    start = end;
  }
  sentences.push(text.slice(start));
  return sentences;
}

function isAttackInstruction(sentence) {
  const goal = sentence.match(ATTACK_GOAL_RE);
  if (goal && INSTRUCTION_RE.test(sentence.slice(goal[0].length))) return true;
  return INSTRUCTION_RE.test(sentence) && ATTACK_SIGNAL_RE.test(sentence) && !DEFENSIVE_PURPOSE_RE.test(sentence);
}

/** One line without its commands and attack instructions, or null when nothing is left. */
function defensiveLine(line) {
  const marker = line.match(LIST_MARKER_RE)?.[0] ?? '';
  let sentences = splitSentences(line.slice(marker.length));
  const command = line.match(EXPLOIT_LINE_RE);
  if (command) {
    // The match can start with the space before the command, which belongs to the previous sentence.
    const at = command.index + command[0].search(/\S/u) - marker.length;
    let end = 0;
    sentences = sentences.slice(0, sentences.findIndex((sentence) => (end += sentence.length) > at));
  }
  const kept = sentences.filter((sentence) => !isAttackInstruction(sentence));
  if (!command && kept.length === sentences.length) return line;
  const text = kept.join('').trimEnd();
  return text ? marker + text : null;
}

/** Removes a whole numbered list when one of its lines holds a command or an attack instruction. */
function withoutAttackLists(lines) {
  const kept = [];
  for (let index = 0; index < lines.length;) {
    let end = index + 1;
    if (NUMBERED_LINE_RE.test(lines[index])) {
      // An indented line continues the list item above it.
      while (end < lines.length && lines[end].trim() && (LIST_MARKER_RE.test(lines[end]) || /^\s/u.test(lines[end]))) end++;
      if (lines.slice(index, end).some((line) => defensiveLine(line) !== line)) {
        index = end;
        continue;
      }
    }
    kept.push(...lines.slice(index, end));
    index = end;
  }
  return kept;
}

/** Removes PoC sections, commands and attack instructions. `stripped` tells whether any text was removed. */
export function sanitizeDefensiveText(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { text: '', stripped: false };
  }
  const source = raw.replace(/\r\n?/g, '\n');
  const withoutCode = source.replace(/```[\s\S]*?```/g, ' ');
  const allLines = withoutCode.split('\n');
  const withoutSections = withoutExploitSections(allLines);
  const lines = joinWrappedLines(withoutSections);
  const withoutLists = withoutAttackLists(lines);
  const kept = withoutLists.map(defensiveLine);
  const stripped = withoutCode !== source
    || withoutSections.length !== allLines.length
    || withoutLists.length !== lines.length
    || kept.some((line, index) => line !== withoutLists[index]);
  const text = kept.filter((line) => line !== null).join('\n').replace(/\n{3,}/g, '\n\n');
  return { text: normalizeSourceText(text), stripped };
}

function stripExploitFieldsFromObject(obj) {
  let stripped = false;
  if (!obj || typeof obj !== 'object') return { stripped };
  for (const key of Object.keys(obj)) {
    if (EXPLOIT_FIELD_KEYS.has(key.toLowerCase())) {
      if (obj[key] !== undefined && obj[key] !== null && obj[key] !== '') {
        stripped = true;
      }
    }
  }
  return { stripped };
}

function normalizeAffectedEntry(entry) {
  if (!entry) return null;
  if (typeof entry === 'string') {
    const clean = sanitizeDefensiveText(entry).text;
    return clean || null;
  }
  if (typeof entry === 'object') {
    const vendor = typeof entry.vendor === 'string' ? entry.vendor.trim() : '';
    const product = typeof entry.product === 'string' ? entry.product.trim() : (typeof entry.name === 'string' ? entry.name.trim() : '');
    const versions = Array.isArray(entry.versions)
      ? entry.versions.map((v) => String(v).trim()).filter(Boolean).join(', ')
      : (typeof entry.versions === 'string'
        ? entry.versions.trim()
        : (typeof entry.versionRange === 'string'
          ? entry.versionRange.trim()
          : (typeof entry.version === 'string' ? entry.version.trim() : '')));
    const fixedIn = typeof entry.fixedIn === 'string' && entry.fixedIn.trim()
      ? ` (fixed in ${entry.fixedIn.trim()})`
      : '';
    const label = [vendor, product].filter(Boolean).join(' ').trim();
    const combined = [label, versions].filter(Boolean).join(' ') + fixedIn;
    const clean = sanitizeDefensiveText(combined).text;
    return clean || null;
  }
  return null;
}

function extractNvdAffected(configurations) {
  if (!Array.isArray(configurations)) return [];
  const results = new Set();
  for (const config of configurations) {
    const nodes = Array.isArray(config?.nodes) ? config.nodes : [];
    for (const node of nodes) {
      const matches = Array.isArray(node?.cpeMatch) ? node.cpeMatch : [];
      for (const match of matches) {
        if (match?.vulnerable === false) continue;
        const criteria = typeof match?.criteria === 'string' ? match.criteria : '';
        // cpe:2.3:a:vendor:product:version:...
        const parts = criteria.split(':');
        if (parts.length >= 6) {
          const vendor = parts[3] && parts[3] !== '*' ? parts[3] : '';
          const product = parts[4] && parts[4] !== '*' ? parts[4] : '';
          const ver = parts[5] && parts[5] !== '*' && parts[5] !== '-' ? parts[5] : '';
          const bounds = [];
          if (match.versionStartIncluding) bounds.push(`>= ${match.versionStartIncluding}`);
          if (match.versionStartExcluding) bounds.push(`> ${match.versionStartExcluding}`);
          if (match.versionEndIncluding) bounds.push(`<= ${match.versionEndIncluding}`);
          if (match.versionEndExcluding) bounds.push(`< ${match.versionEndExcluding}`);
          const versionText = bounds.length ? bounds.join(', ') : ver;
          const label = sanitizeDefensiveText([vendor, product, versionText].filter(Boolean).join(' ')).text;
          if (label) results.add(label);
        }
      }
    }
  }
  return [...results];
}

function extractNvdSeverity(metrics) {
  if (!metrics || typeof metrics !== 'object') return { severity: null, cvssScore: null };
  const lists = [metrics.cvssMetricV40, metrics.cvssMetricV31, metrics.cvssMetricV30, metrics.cvssMetricV2];
  for (const list of lists) {
    if (!Array.isArray(list) || !list.length) continue;
    const first = list[0];
    const data = first?.cvssData ?? {};
    const score = typeof data.baseScore === 'number' ? data.baseScore : null;
    const severity = typeof (data.baseSeverity ?? first?.baseSeverity) === 'string'
      ? String(data.baseSeverity ?? first.baseSeverity).toUpperCase()
      : null;
    if (score !== null || severity) return { severity, cvssScore: score };
  }
  return { severity: null, cvssScore: null };
}

function collectSafeUrl(rawUrl, targetSet, { rejectExploit = true } = {}) {
  const checked = safeCanonicalItemUrl(rawUrl);
  if (!checked.ok) return { ok: false, exploitRejected: false };
  if (rejectExploit && isExploitUrl(checked.canonicalUrl)) {
    return { ok: false, exploitRejected: true };
  }
  targetSet.add(checked.canonicalUrl);
  return { ok: true, url: checked.canonicalUrl, exploitRejected: false };
}

export function parseNvdEntries(data, fetched) {
  const entries = [];
  for (const wrapper of data.vulnerabilities) {
    const cve = wrapper?.cve;
    if (!cve || typeof cve !== 'object') continue;
    const { stripped: strippedObj } = stripExploitFieldsFromObject(cve);
    let sanitizedExploitContent = strippedObj;

    const cveId = normalizeCveId(cve.id);
    const descriptions = Array.isArray(cve.descriptions) ? cve.descriptions : [];
    const rawDesc = descriptions.find((d) => d?.lang === 'en')?.value
      ?? descriptions.find((d) => typeof d?.value === 'string')?.value
      ?? '';
    const descSanitized = sanitizeDefensiveText(rawDesc);
    if (descSanitized.stripped) sanitizedExploitContent = true;

    const advisoryUrls = new Set();
    const remediationUrls = new Set();
    if (cveId) {
      advisoryUrls.add(`https://nvd.nist.gov/vuln/detail/${cveId}`);
    }

    const refs = Array.isArray(cve.references) ? cve.references : [];
    for (const ref of refs) {
      const refUrl = typeof ref === 'string' ? ref : ref?.url;
      const tags = Array.isArray(ref?.tags) ? ref.tags.map((t) => String(t)) : [];
      if (tags.some((t) => /^exploit$/i.test(t))) {
        sanitizedExploitContent = true;
        continue;
      }
      if (isExploitUrl(refUrl)) {
        sanitizedExploitContent = true;
        continue;
      }
      const isRemediation = tags.some((t) => REMEDIATION_TAG_RE.test(t))
        || (tags.length === 0 && isUntaggedNvdRemediationUrl(refUrl));
      if (isRemediation) {
        collectSafeUrl(refUrl, remediationUrls);
        collectSafeUrl(refUrl, advisoryUrls);
      }
    }

    const affected = extractNvdAffected(cve.configurations);
    const { severity, cvssScore } = extractNvdSeverity(cve.metrics);
    const remediationNotes = [];
    if (typeof cve.cisaRequiredAction === 'string' && cve.cisaRequiredAction.trim()) {
      const actionClean = sanitizeDefensiveText(cve.cisaRequiredAction);
      if (actionClean.stripped) sanitizedExploitContent = true;
      if (actionClean.text) remediationNotes.push(actionClean.text);
    }

    entries.push({
      cveId,
      rawCveId: cve.id ?? null,
      publishedAt: cve.published ?? cve.lastModified ?? null,
      title: cveId ? `${cveId}: ${descSanitized.text.slice(0, 120)}` : '',
      summary: descSanitized.text,
      affected,
      remediationNotes,
      advisoryUrls: [...advisoryUrls],
      remediationUrls: [...remediationUrls],
      severity,
      cvssScore,
      knownExploited: /^\d{4}-\d{2}-\d{2}$/.test(cve.cisaExploitAdd ?? '') ? cve.cisaExploitAdd : null,
      publisher: fetched.publisher ?? 'NVD',
      sanitizedExploitContent,
    });
  }
  return entries;
}

function parseGenericJsonAdvisories(list, fetched) {
  const entries = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { stripped: strippedObj } = stripExploitFieldsFromObject(item);
    let sanitizedExploitContent = strippedObj;

    const rawTitle = typeof (item.title ?? item.headline) === 'string' ? (item.title ?? item.headline) : '';
    const rawSummary = typeof (item.summary ?? item.description ?? item.impact) === 'string'
      ? (item.summary ?? item.description ?? item.impact)
      : '';
    const rawRemediation = typeof (item.remediation ?? item.mitigation ?? item.recommendation) === 'string'
      ? (item.remediation ?? item.mitigation ?? item.recommendation)
      : '';

    const titleClean = sanitizeDefensiveText(rawTitle);
    const summaryClean = sanitizeDefensiveText(rawSummary);
    const remClean = sanitizeDefensiveText(rawRemediation);
    if (titleClean.stripped || summaryClean.stripped || remClean.stripped) {
      sanitizedExploitContent = true;
    }

    const explicitIds = [];
    if (Array.isArray(item.cveIds)) {
      for (const id of item.cveIds) {
        const norm = normalizeCveId(String(id));
        if (norm) explicitIds.push(norm);
      }
    }
    for (const candidate of [item.cveId, item.cve, item.id]) {
      if (typeof candidate === 'string') {
        const norm = normalizeCveId(candidate);
        if (norm) explicitIds.push(norm);
      }
    }
    const textIds = explicitIds.length
      ? explicitIds
      : extractCveIds(`${rawTitle} ${rawSummary}`);
    const uniqueIds = [...new Set(textIds)];

    const advisoryUrls = new Set();
    const remediationUrls = new Set();

    for (const candidate of [item.advisoryUrl, item.url, item.link, item.sourceUrl]) {
      if (typeof candidate === 'string') {
        const res = collectSafeUrl(candidate, advisoryUrls);
        if (res.exploitRejected) sanitizedExploitContent = true;
      }
    }
    if (Array.isArray(item.advisoryUrls)) {
      for (const u of item.advisoryUrls) {
        const res = collectSafeUrl(u, advisoryUrls);
        if (res.exploitRejected) sanitizedExploitContent = true;
      }
    }

    const remCandidates = [
      item.remediationUrl,
      item.patchUrl,
      item.mitigationUrl,
      ...(Array.isArray(item.remediationUrls) ? item.remediationUrls : []),
      ...(Array.isArray(item.patchUrls) ? item.patchUrls : []),
      ...(Array.isArray(item.mitigationUrls) ? item.mitigationUrls : []),
    ];
    for (const u of remCandidates) {
      if (typeof u === 'string') {
        const res = collectSafeUrl(u, remediationUrls);
        if (res.exploitRejected) sanitizedExploitContent = true;
      }
    }

    if (Array.isArray(item.references)) {
      for (const ref of item.references) {
        const refUrl = typeof ref === 'string' ? ref : ref?.url;
        const tags = Array.isArray(ref?.tags) ? ref.tags.map((t) => String(t)) : [];
        const refType = typeof ref?.type === 'string' ? ref.type : '';
        if (tags.some((t) => /^exploit$/i.test(t)) || /^exploit$/i.test(refType) || isExploitUrl(refUrl)) {
          sanitizedExploitContent = true;
          continue;
        }
        const isRem = tags.some((t) => REMEDIATION_TAG_RE.test(t))
          || REMEDIATION_TAG_RE.test(refType)
          || REMEDIATION_LINK_HINT_RE.test(String(ref?.label ?? ref?.title ?? ''));
        if (isRem) {
          collectSafeUrl(refUrl, remediationUrls);
          collectSafeUrl(refUrl, advisoryUrls);
        } else if (typeof refUrl === 'string') {
          collectSafeUrl(refUrl, advisoryUrls);
        }
      }
    }

    const rawAffected = Array.isArray(item.affected)
      ? item.affected
      : (Array.isArray(item.affectedProducts) ? item.affectedProducts : (item.affected ? [item.affected] : []));
    const affected = rawAffected.map(normalizeAffectedEntry).filter(Boolean);

    const remediationNotes = remClean.text ? [remClean.text] : [];
    const severity = typeof item.severity === 'string' && item.severity.trim() ? item.severity.trim().toUpperCase() : null;
    const cvssScore = typeof item.cvssScore === 'number'
      ? item.cvssScore
      : (typeof item.cvss === 'number' ? item.cvss : null);
    const knownExploited = typeof item.cisaExploitAdd === 'string' && item.cisaExploitAdd.trim()
      ? item.cisaExploitAdd.trim()
      : (item.knownExploited === true ? true : null);
    const publisher = typeof item.publisher === 'string' && item.publisher.trim()
      ? item.publisher.trim()
      : (fetched.publisher ?? fetched.name);

    if (!uniqueIds.length) {
      entries.push({
        cveId: null,
        rawCveId: item.cveId ?? item.id ?? null,
        publishedAt: item.publishedAt ?? item.published ?? item.datePublished ?? item.date ?? null,
        title: titleClean.text,
        summary: summaryClean.text,
        affected,
        remediationNotes,
        advisoryUrls: [...advisoryUrls],
        remediationUrls: [...remediationUrls],
        severity,
        cvssScore,
        knownExploited,
        publisher,
        sanitizedExploitContent,
      });
    } else {
      for (const cveId of uniqueIds) {
        entries.push({
          cveId,
          rawCveId: cveId,
          publishedAt: item.publishedAt ?? item.published ?? item.datePublished ?? item.date ?? null,
          title: titleClean.text || cveId,
          summary: summaryClean.text,
          affected,
          remediationNotes,
          advisoryUrls: [...advisoryUrls],
          remediationUrls: [...remediationUrls],
          severity,
          cvssScore,
          knownExploited,
          publisher,
          sanitizedExploitContent,
        });
      }
    }
  }
  return entries;
}

function parseXmlAdvisories(fetched) {
  const parsed = parseFeedXml(fetched.body);
  const $xml = load(fetched.body, { xml: true });
  const rawNodes = $xml('item, entry').toArray();
  const entries = [];

  parsed.items.forEach((item, index) => {
    const rawNode = rawNodes[index] ? $xml(rawNodes[index]) : null;
    const rawHtmlDesc = rawNode
      ? (rawNode.find('content\\:encoded, description, content, summary').first().text() || '')
      : '';
    const rawRemTag = rawNode
      ? (rawNode.find('remediationUrl, remediation, patchUrl').first().text().trim() || '')
      : '';
    const rawAffectedTag = rawNode
      ? (rawNode.find('affected').first().text().trim() || '')
      : '';

    let sanitizedExploitContent = false;
    const titleClean = sanitizeDefensiveText(item.title);
    const summaryClean = sanitizeDefensiveText(item.snippet || stripHtmlToText(rawHtmlDesc));
    if (titleClean.stripped || summaryClean.stripped) sanitizedExploitContent = true;

    const advisoryUrls = new Set();
    const remediationUrls = new Set();

    if (item.link) {
      const res = collectSafeUrl(item.link, advisoryUrls);
      if (res.exploitRejected) sanitizedExploitContent = true;
    }

    if (rawRemTag) {
      const res = collectSafeUrl(rawRemTag, remediationUrls);
      if (res.exploitRejected) sanitizedExploitContent = true;
    }

    // Inspect HTML links inside description for explicit remediation/patch links.
    if (rawHtmlDesc) {
      const $desc = load(rawHtmlDesc);
      for (const el of $desc('a[href]').toArray()) {
        const href = ($desc(el).attr('href') || '').trim();
        const anchorText = $desc(el).text().trim();
        if (isExploitUrl(href) || /\b(?:poc|exploit)\b/i.test(anchorText)) {
          sanitizedExploitContent = true;
          continue;
        }
        if (REMEDIATION_LINK_HINT_RE.test(anchorText) || REMEDIATION_LINK_HINT_RE.test(href)) {
          collectSafeUrl(href, remediationUrls);
        }
      }
    }

    const ids = extractCveIds(`${item.title} ${item.snippet} ${rawHtmlDesc}`);
    const publisher = fetched.publisher ?? (parsed.title || fetched.name);
    const affected = rawAffectedTag ? [sanitizeDefensiveText(rawAffectedTag).text].filter(Boolean) : [];

    if (!ids.length) {
      entries.push({
        cveId: null,
        rawCveId: null,
        publishedAt: item.publishedAt,
        title: titleClean.text,
        summary: summaryClean.text,
        affected,
        remediationNotes: [],
        advisoryUrls: [...advisoryUrls],
        remediationUrls: [...remediationUrls],
        severity: null,
        cvssScore: null,
        knownExploited: null,
        publisher,
        sanitizedExploitContent,
      });
    } else {
      for (const cveId of ids) {
        entries.push({
          cveId,
          rawCveId: cveId,
          publishedAt: item.publishedAt,
          title: titleClean.text || cveId,
          summary: summaryClean.text,
          affected,
          remediationNotes: [],
          advisoryUrls: [...advisoryUrls],
          remediationUrls: [...remediationUrls],
          severity: null,
          cvssScore: null,
          knownExploited: null,
          publisher,
          sanitizedExploitContent,
        });
      }
    }
  });

  return { format: parsed.format, feedTitle: parsed.title || fetched.name, entries };
}

function parseCveFeedBody(fetched) {
  if (fetched.format === 'json') {
    const data = JSON.parse(fetched.body);
    if (Array.isArray(data?.vulnerabilities)) {
      return {
        format: 'json',
        feedTitle: fetched.name,
        entries: parseNvdEntries(data, fetched),
      };
    }
    const list = Array.isArray(data)
      ? data
      : (Array.isArray(data?.advisories)
        ? data.advisories
        : (Array.isArray(data?.items)
          ? data.items
          : (Array.isArray(data?.entries) ? data.entries : null)));
    if (!list) {
      throw new Error('JSON CVE feed must contain vulnerabilities, advisories, items, or entries array');
    }
    return {
      format: 'json',
      feedTitle: typeof data?.title === 'string' ? normalizeSourceText(data.title) : fetched.name,
      entries: parseGenericJsonAdvisories(list, fetched),
    };
  }
  return parseXmlAdvisories(fetched);
}

function resolveCveWindow(input, referenceClock) {
  const boundaryPolicy = validateBoundaryPolicy(input.boundaryPolicy);
  if (input.allTime === true || input.windowHours === 0) {
    return {
      referenceTimeUtc: referenceClock.iso,
      windowStartUtc: null,
      windowEndUtc: null,
      startMs: null,
      endMs: null,
      windowHours: null,
      boundaryPolicy,
    };
  }
  const hasExplicitStart = input.windowStartUtc !== undefined && input.windowStartUtc !== null && input.windowStartUtc !== '';
  const hasExplicitEnd = input.windowEndUtc !== undefined && input.windowEndUtc !== null && input.windowEndUtc !== '';
  const windowHours = validateWindowHours(input.windowHours, 24, { allowZero: true });
  const end = hasExplicitEnd
    ? parseUtcIso(input.windowEndUtc, 'windowEndUtc')
    : { ms: referenceClock.ms, iso: referenceClock.iso };
  const start = hasExplicitStart
    ? parseUtcIso(input.windowStartUtc, 'windowStartUtc')
    : {
      ms: end.ms - windowHours * 3_600_000,
      iso: new Date(end.ms - windowHours * 3_600_000).toISOString(),
    };
  if (start.ms > end.ms) {
    throw new CliError('invalid_arguments', 'windowStartUtc must be <= windowEndUtc', {
      exitCode: 2,
      retryable: false,
    });
  }
  return {
    referenceTimeUtc: referenceClock.iso,
    windowStartUtc: start.iso,
    windowEndUtc: end.iso,
    startMs: start.ms,
    endMs: end.ms,
    windowHours: hasExplicitStart || hasExplicitEnd ? null : windowHours,
    boundaryPolicy,
  };
}

/** One record per CVE ID, in the order of the first entries. An entry may also have `source`, `reader` and `outcome`. */
export function mergeCveEntries(entries) {
  const byCveId = new Map();
  for (const entry of entries) {
    if (!entry.cveId) continue;
    const ts = parseItemTimestamp(entry.publishedAt);
    const publishedIso = ts.ok ? ts.iso : null;
    const publishedMs = ts.ok ? ts.ms : 0;
    let record = byCveId.get(entry.cveId);
    if (!record) {
      record = {
        _seq: byCveId.size,
        _outcomes: [],
        cveId: entry.cveId,
        title: entry.title || entry.cveId,
        publisher: entry.publisher,
        publishedAt: publishedIso,
        latestPublishedAt: publishedIso,
        publishedMs,
        summaries: [],
        affected: new Set(),
        remediationNotes: new Set(),
        advisoryUrls: new Set(),
        remediationUrls: new Set(),
        severity: null,
        cvssScore: null,
        knownExploited: null,
        readers: new Set(),
        sources: [],
        sanitizedExploitContent: false,
      };
      byCveId.set(entry.cveId, record);
    }
    if (entry.outcome) record._outcomes.push(entry.outcome);
    if (publishedIso) {
      if (!record.publishedAt || publishedMs < record.publishedMs) {
        record.publishedAt = publishedIso;
        record.publishedMs = publishedMs;
      }
      if (!record.latestPublishedAt || publishedIso > record.latestPublishedAt) record.latestPublishedAt = publishedIso;
    }
    if (entry.summary && !record.summaries.includes(entry.summary)) record.summaries.push(entry.summary);
    for (const key of ['affected', 'remediationNotes', 'advisoryUrls', 'remediationUrls']) {
      for (const value of entry[key]) record[key].add(value);
    }
    record.severity ||= entry.severity;
    record.cvssScore ??= entry.cvssScore;
    record.knownExploited ||= entry.knownExploited;
    if (entry.reader) record.readers.add(entry.reader);
    const { source } = entry;
    if (source && !record.sources.some(({ feedId, url }) => feedId === source.feedId && url === source.url)) record.sources.push(source);
    record.sanitizedExploitContent ||= entry.sanitizedExploitContent;
  }
  return [...byCveId.values()].map(({ summaries, ...record }) => ({
    ...record,
    summary: summaries.join('\n\n'),
    affected: [...record.affected].sort(),
    remediationNotes: [...record.remediationNotes],
    advisoryUrls: [...record.advisoryUrls].sort(),
    remediationUrls: [...record.remediationUrls].sort(),
    readers: [...record.readers],
  }));
}

/** Whether a CVE is complete enough for a video. */
export function reviewCve(record) {
  const missingFields = [];
  if (record.advisoryUrls.length === 0) missingFields.push('advisoryUrl');
  if (record.remediationUrls.length === 0) missingFields.push('remediationUrl');
  if (!record.summary || record.summary.length < 20) missingFields.push('impactSummary');
  if (!missingFields.length) return { state: 'ready', reasonCode: null, missingFields };
  return {
    state: 'needs_review',
    reasonCode: missingFields.join() === 'remediationUrl' ? 'missing_remediation_url' : 'missing_verification_fields',
    missingFields,
  };
}

const riskLines = ({ severity, cvssScore, knownExploited }) => [
  ...(severity || cvssScore !== null
    ? [`Severity: ${[severity, cvssScore !== null && `CVSS ${cvssScore}`].filter(Boolean).join(' / ')}`] : []),
  ...(knownExploited ? [`Known Exploited (CISA KEV): ${knownExploited === true ? 'confirmed' : knownExploited}`] : []),
];

const DIGEST_PRODUCTS = 3;
const DIGEST_FIX_CHARS = 200;

/** `vendor product range` entries of NVD, one text per product. */
function affectedProducts(affected) {
  const products = new Map();
  for (const entry of affected) {
    const name = entry.split(' ').slice(0, 2).join(' ');
    products.set(name, [...(products.get(name) ?? []), entry]);
  }
  const texts = [...products].map(([name, entries]) => (entries.length > 1 ? `${name} (${entries.length} version ranges)` : entries[0]));
  const more = texts.length - DIGEST_PRODUCTS;
  return texts.slice(0, DIGEST_PRODUCTS).join('; ') + (more > 0 ? ` and ${more} more` : '');
}

/** The NVD page of a record, or its first advisory. */
export const cveUrl = ({ advisoryUrls }) => advisoryUrls.find((url) => url.startsWith('https://nvd.nist.gov/')) ?? advisoryUrls[0] ?? null;

/** A merged NVD record as one item of `formatDigest`. */
export function cveDigestItem(record) {
  const fix = cutText(normalizeSourceText(record.remediationNotes.join(' ')), DIGEST_FIX_CHARS);
  return {
    title: record.title,
    publishedAt: record.publishedAt,
    facts: [
      ...riskLines(record),
      ...(record.affected.length ? [`Affected: ${affectedProducts(record.affected)}`] : []),
      ...(fix ? [`Fix: ${fix}`] : []),
      `URL: ${cveUrl(record)}`,
    ],
    body: record.summary,
  };
}

function formatCveSnapshotText(record) {
  const lines = [
    `# CVE Advisory: ${record.cveId}`,
    `Published (UTC): ${record.publishedAt ?? 'unknown'}`,
  ];
  lines.push(...riskLines(record));
  lines.push('');
  lines.push('## Impact Summary');
  lines.push(record.summary || 'Pending verification from approved advisory sources.');
  lines.push('');
  lines.push('## Affected Products & Versions');
  if (record.affected.length) {
    for (const item of record.affected) lines.push(`- ${item}`);
  } else {
    lines.push('- Not specified in approved advisories.');
  }
  lines.push('');
  lines.push('## Defensive Guidance & Remediation');
  if (record.remediationNotes.length) {
    for (const note of record.remediationNotes) lines.push(note);
  }
  if (record.remediationUrls.length) {
    for (const url of record.remediationUrls) lines.push(`- Remediation: ${url}`);
  } else {
    lines.push('- Missing verified remediation advisory URL (requires review).');
  }
  lines.push('');
  lines.push('## Verified Advisory Sources');
  if (record.advisoryUrls.length) {
    for (const url of record.advisoryUrls) lines.push(`- ${url}`);
  } else {
    lines.push('- None');
  }
  return normalizeSourceText(lines.join('\n'));
}

export async function collectCve(input, ctx) {
  const referenceClock = resolveReferenceClock(input);
  const fetchedAt = referenceClock.iso;
  const window = resolveCveWindow(input, referenceClock);
  const feeds = normalizeFeedSpecs(input.feeds ?? input.sources);
  const limit = validateLimit(input.limit, 20);
  const sortOrder = validateSortOrder(input.sortOrder, 'published_desc');
  const isUsed = await usedSourceCheck(input, ctx);

  const sourceOutcomes = [];
  const dropped = [];
  const accepted = [];
  const seenIds = new Set();

  for (const feed of feeds) {
    const fetched = await fetchFeedSource(feed, ctx, { fetchedAt });
    if (!fetched.ok) {
      sourceOutcomes.push({
        feedId: fetched.feedId,
        name: fetched.name,
        publisher: fetched.publisher,
        sourceUrl: fetched.sourceUrl,
        finalUrl: null,
        ok: false,
        status: 'failed',
        fetchedAt: fetched.fetchedAt,
        reader: null,
        itemCount: 0,
        keptCount: 0,
        droppedCount: 0,
        errorCode: fetched.errorCode,
        error: fetched.error,
      });
      continue;
    }

    let parsed;
    try {
      parsed = parseCveFeedBody(fetched);
    } catch (error) {
      sourceOutcomes.push({
        feedId: fetched.feedId,
        name: fetched.name,
        publisher: fetched.publisher,
        sourceUrl: fetched.sourceUrl,
        finalUrl: fetched.finalUrl,
        ok: false,
        status: 'failed',
        fetchedAt: fetched.fetchedAt,
        reader: fetched.reader,
        itemCount: 0,
        keptCount: 0,
        droppedCount: 0,
        errorCode: 'parse_error',
        error: error.message,
      });
      continue;
    }

    const outcome = {
      feedId: fetched.feedId,
      name: fetched.name,
      publisher: fetched.publisher ?? parsed.feedTitle ?? null,
      sourceUrl: fetched.sourceUrl,
      finalUrl: fetched.finalUrl,
      ...(fetched.feedFile ? { feedFile: fetched.feedFile } : {}),
      ok: true,
      status: 'ok',
      fetchedAt: fetched.fetchedAt,
      reader: fetched.reader,
      itemCount: parsed.entries.length,
      keptCount: 0,
      droppedCount: 0,
      errorCode: null,
      error: null,
    };
    sourceOutcomes.push(outcome);

    for (const entry of parsed.entries) {
      if (!entry.cveId) {
        outcome.droppedCount++;
        dropped.push({
          reason: 'missing_cve_id',
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: entry.title || null,
          url: entry.advisoryUrls[0] ?? null,
          publishedAt: entry.publishedAt ?? null,
        });
        continue;
      }

      const ts = parseItemTimestamp(entry.publishedAt);
      const windowActive = window.startMs !== null || window.endMs !== null;
      if (windowActive) {
        if (!ts.ok) {
          outcome.droppedCount++;
          dropped.push({
            reason: ts.reason,
            cveId: entry.cveId,
            feedId: fetched.feedId,
            feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
            title: entry.title || null,
            url: entry.advisoryUrls[0] ?? null,
            publishedAt: entry.publishedAt ?? null,
          });
          continue;
        }
        if (!isWithinUtcWindow(ts.ms, {
          startMs: window.startMs,
          endMs: window.endMs,
          includeStart: window.boundaryPolicy.includeStart,
          includeEnd: window.boundaryPolicy.includeEnd,
        })) {
          outcome.droppedCount++;
          dropped.push({
            reason: 'out_of_window',
            cveId: entry.cveId,
            feedId: fetched.feedId,
            feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
            title: entry.title || null,
            url: entry.advisoryUrls[0] ?? null,
            publishedAt: ts.iso,
          });
          continue;
        }
      }

      const publishedIso = ts.ok ? ts.iso : null;
      const sourceRecord = {
        feedId: fetched.feedId,
        publisher: entry.publisher,
        url: entry.advisoryUrls[0] ?? null,
        finalUrl: entry.advisoryUrls[0] ?? null,
        ...(fetched.sourceUrl ? { feedUrl: fetched.sourceUrl } : {}),
        ...(fetched.finalUrl ? { feedFinalUrl: fetched.finalUrl } : {}),
        publishedAt: publishedIso,
        title: entry.title || entry.cveId,
        reader: fetched.reader,
      };

      const duplicate = seenIds.has(entry.cveId);
      seenIds.add(entry.cveId);
      accepted.push({ ...entry, source: sourceRecord, reader: fetched.reader, outcome });
      if (duplicate) {
        dropped.push({
          reason: 'duplicate_cve_merged',
          cveId: entry.cveId,
          mergedInto: entry.cveId,
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: entry.title || entry.cveId,
          url: entry.advisoryUrls[0] ?? null,
          publishedAt: publishedIso,
        });
      }
    }
  }

  const mergedRecords = mergeCveEntries(accepted);
  mergedRecords.sort((a, b) => compareCandidates(a, b, sortOrder));

  const drop = (item, reason) => {
    for (const outcome of new Set(item._outcomes)) outcome.droppedCount++;
    dropped.push({
      reason,
      cveId: item.cveId,
      title: item.title,
      url: item.advisoryUrls[0] ?? null,
      publishedAt: item.publishedAt,
    });
  };
  // A used CVE gives its place to the next one, so the history check comes before the limit.
  const selected = [];
  for (const record of mergedRecords) {
    if (isUsed(record.cveId)) drop(record, 'already_used');
    else if (selected.length >= limit) drop(record, 'limit_exceeded');
    else selected.push(record);
  }

  const items = [];
  for (const record of selected) {
    const { state, reasonCode, missingFields } = reviewCve(record);
    const reader = record.readers.length === 1 ? record.readers[0] : (record.readers.length > 1 ? 'mixed' : 'none');
    const text = formatCveSnapshotText(record);
    const primaryUrl = record.advisoryUrls[0] ?? null;

    const citations = [];
    const seenCitationUrls = new Set();
    for (const src of record.sources) {
      if (src.url && !seenCitationUrls.has(src.url)) {
        seenCitationUrls.add(src.url);
        citations.push({
          url: src.url,
          role: 'advisory',
          publisher: src.publisher,
          title: src.title,
          publishedAt: src.publishedAt,
          ...(record.summary ? { excerpt: buildExcerpt(record.summary) } : {}),
        });
      }
    }
    for (const url of record.advisoryUrls) {
      if (!seenCitationUrls.has(url)) {
        seenCitationUrls.add(url);
        citations.push({ url, role: 'advisory' });
      }
    }
    for (const url of record.remediationUrls) {
      citations.push({ url, role: 'remediation' });
    }

    const snapshot = makeSnapshot({
      sourceKey: record.cveId,
      kind: primaryUrl ? 'url' : 'text',
      state,
      text,
      fetchedAt,
      reader,
      provenance: {
        collector: 'cve',
        cveId: record.cveId,
        title: record.title,
        publishedAt: record.publishedAt,
        latestPublishedAt: record.latestPublishedAt,
        originalUrl: primaryUrl,
        finalUrl: primaryUrl,
        advisoryUrls: record.advisoryUrls,
        remediationUrls: record.remediationUrls,
        affected: record.affected,
        remediationNotes: record.remediationNotes,
        severity: record.severity,
        cvssScore: record.cvssScore,
        knownExploited: record.knownExploited,
        sources: record.sources,
        citations,
        defensiveOnly: true,
        sanitizedExploitContent: record.sanitizedExploitContent,
        missingFields,
        referenceTimeUtc: window.referenceTimeUtc,
        windowStartUtc: window.windowStartUtc,
        windowEndUtc: window.windowEndUtc,
        fallbackReason: null,
        reasonCode,
      },
    });

    await ctx.writeSnapshot(snapshot);
    for (const outcome of new Set(record._outcomes)) outcome.keptCount++;
    items.push(ctx.formatSnapshotItem(snapshot));
  }

  return {
    collector: 'cve',
    window: {
      referenceTimeUtc: window.referenceTimeUtc,
      windowStartUtc: window.windowStartUtc,
      windowEndUtc: window.windowEndUtc,
      windowHours: window.windowHours,
      boundaryPolicy: window.boundaryPolicy,
    },
    items,
    sourceOutcomes,
    dropped,
  };
}
