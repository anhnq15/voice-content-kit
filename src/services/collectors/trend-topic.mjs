// A few articles about one topic of a trend report, as one snapshot. The topic is named or chosen by rules, without AI.
import { systemClock } from '../../adapters/http.mjs';
import { CliError } from '../cli-v1.mjs';
import { formatDigest } from '../digest.mjs';
import { normalizeWorkflowScope } from '../history-store.mjs';
import { canonicalizeUrl } from '../source.mjs';
import { parseTopicGroups, TOPIC_GROUPS } from '../trends/channel.mjs';
import { isStale, loadTrend, trendProvenance } from '../trends/scoring.mjs';
import { buildExcerpt, makeSnapshot, resolveReferenceClock, safeCanonicalItemUrl } from './common.mjs';
import { cveDigestItem, cveUrl, extractCveIds, isExploitUrl, mergeCveEntries, parseNvdEntries, reviewCve, sanitizeDefensiveText } from './cve.mjs';
import { readNvd } from './nvd.mjs';

export const TREND_TOPIC_KEY_PREFIX = 'trend-topic:';
export { TOPIC_GROUPS };
/** As in trend-report.v1.schema.json. */
const TOPIC_KEY = new RegExp(`^(?:${TOPIC_GROUPS.join('|')})/[a-z0-9-]+$`, 'u');
const MAX_TOPIC_KEY_CHARS = 128;
const MAX_EXCLUDED = 50;

// Review the first two and DEFAULT_RECENT_DAYS after four weeks of real topics.
const MIN_ARTICLES = 2;
const MIN_HOSTS = 2;
const DEFAULT_RECENT_DAYS = 30;
const MAX_RECENT_DAYS = 90;
const MAX_ARTICLES = 6;
const MAX_LINKS_PER_HOST = 2;
const MAX_TOPICS_READ = 5;
const MAX_TOPICS_READ_GROUPS = 10; // with several groups named, which share one ranking
const MIN_ARTICLE_CHARS = 400;
const READING_MS = 180_000; // for all topics, waits included
const DAY_MS = 86_400_000;

const NO_ARTICLE_HOST = /(?:^|\.)(?:youtube\.com|youtu\.be|x\.com|twitter\.com|facebook\.com|instagram\.com|tiktok\.com|reddit\.com|trends\.google\.com)$/u;
const CVE_RECORD_HOSTS = new Set(['nvd.nist.gov', 'cve.org', 'www.cve.org', 'cve.mitre.org']);

const INPUT_KEYS = new Set(['kind', 'collector', 'trendTopic', 'trendReport', 'topicGroup', 'excludeTopics', 'recentDays', 'onlyNew',
  'workflowScope', 'dedupPolicy', 'template', 'action', 'presentation', 'referenceTimeUtc', 'now', 'clock']);

const invalid = (message) => new CliError('invalid_arguments', message, { exitCode: 2, retryable: false });
const notFound = (message) => new CliError('not_found', message, { exitCode: 3, retryable: false });
const charCount = (text) => Array.from(text).length;

// --------------------------------------------------------------- input ----

function parseExcluded(raw) {
  const keys = [...new Set(String(raw).split(','))].sort();
  const bad = keys.find((key) => key.length > MAX_TOPIC_KEY_CHARS || !TOPIC_KEY.test(key));
  if (bad !== undefined) throw invalid(`--exclude-topics must be topic keys such as ai/open-model, separated by commas: "${bad}"`);
  if (keys.length > MAX_EXCLUDED) throw invalid(`--exclude-topics accepts at most ${MAX_EXCLUDED} topic keys`);
  return keys;
}

function parseRecentDays(raw) {
  const days = typeof raw === 'string' && /^\d+$/u.test(raw) ? Number(raw) : raw;
  if (!Number.isInteger(days) || days < 0 || days > MAX_RECENT_DAYS) {
    throw invalid(`--recent-days must be an integer between 0 and ${MAX_RECENT_DAYS}`);
  }
  return days;
}

/** The checked input. It is also the idempotency payload: `latest` stays as given, and excluded keys are sorted. */
export function normalizeTrendTopicInput(input) {
  const unknown = Object.keys(input).filter((key) => input[key] !== undefined && !INPUT_KEYS.has(key));
  if (unknown.length) throw invalid(`The trend-topic collector does not accept: ${unknown.join(', ')}`);
  const { trendTopic, topicGroup, excludeTopics } = input;
  if (typeof trendTopic !== 'string' || !trendTopic.trim()) throw invalid('--trend-topic is required for the trend-topic collector');
  const auto = trendTopic === 'auto';
  if (!auto && (topicGroup !== undefined || excludeTopics !== undefined)) {
    throw invalid('--topic-group and --exclude-topics require --trend-topic auto');
  }
  const topicGroups = topicGroup === undefined ? undefined : parseTopicGroups(topicGroup);
  if (input.recentDays !== undefined && !input.onlyNew) throw invalid('--recent-days requires --only-new');
  const clock = resolveReferenceClock(input);
  return {
    kind: 'collector',
    collector: 'trend-topic',
    trendTopic,
    trendReport: input.trendReport ?? 'latest',
    // One group keeps the payload it always had, so a request ID from before still matches.
    ...(topicGroups && { topicGroup: topicGroups.join(',') }),
    ...(excludeTopics !== undefined && { excludeTopics: parseExcluded(excludeTopics) }),
    ...(clock.explicit && { referenceTimeUtc: clock.iso }),
    ...(input.onlyNew && {
      onlyNew: true,
      recentDays: parseRecentDays(input.recentDays ?? DEFAULT_RECENT_DAYS),
      workflowScope: normalizeWorkflowScope(input.workflowScope),
      dedupPolicy: input.dedupPolicy,
      template: input.template,
      action: input.action,
      presentation: input.presentation,
    }),
  };
}

// --------------------------------------------------------------- links ----

const hostOf = (url) => new URL(url).hostname.replace(/\.$/u, '');
/** One publisher, with or without `www.`. */
const siteOf = (url) => hostOf(url).replace(/^www\./u, '');

/** The CVE ID of a link to a CVE record. */
const cveRecordId = (url) => (CVE_RECORD_HOSTS.has(hostOf(url)) ? extractCveIds(url)[0] : undefined);

/** Why an address is not worth reading, or undefined. */
function unusableReason(url) {
  const { pathname } = new URL(url);
  const host = siteOf(url);
  if (NO_ARTICLE_HOST.test(host) || (host === 'news.ycombinator.com' && pathname === '/item')
      || (host === 'github.com' && /^\/trending(?:\/|$)/u.test(pathname))) return 'no_article';
  return isExploitUrl(url) ? 'exploit_link' : undefined;
}

/** First links of each site before the second ones, in the order of the report. */
function spreadSites(links) {
  const seen = new Map();
  return links.map((link) => {
    const turn = seen.get(link.site) ?? 0;
    seen.set(link.site, turn + 1);
    return { link, turn };
  }).sort((a, b) => a.turn - b.turn).map(({ link }) => link);
}

/** `links` in the order of the report, with the `reason` of those that cannot be used; `usable` in reading order. */
function topicLinks(topic) {
  const known = new Set();
  const links = topic.evidence.filter(({ url }) => url).map(({ url, title, origin, source }) => {
    const { ok, reason: unsafe, canonicalUrl } = safeCanonicalItemUrl(url);
    if (!ok) return { url, title, reason: unsafe === 'unsafe_url' ? 'blocked_address' : unsafe };
    const reason = known.has(canonicalUrl) ? 'duplicate_url' : unusableReason(canonicalUrl);
    known.add(canonicalUrl);
    return { url, title, canonicalUrl, site: siteOf(canonicalUrl), reason, article: origin === 'agent_web' || source === 'feed-cooccurrence' };
  });
  const usable = links.filter(({ reason }) => !reason);
  return { links, usable: [...spreadSites(usable.filter(({ article }) => article)), ...spreadSites(usable.filter(({ article }) => !article))] };
}

// ------------------------------------------------------------- reading ----

const mentionsCve = (...texts) => texts.some((text) => extractCveIds(text).length > 0);

async function readCve(cveId, reading) {
  const vulnerabilities = await readNvd(reading, { query: cveId, params: { cveId } });
  const record = mergeCveEntries(parseNvdEntries({ vulnerabilities }, {})).find((entry) => entry.cveId === cveId);
  if (!record || reviewCve(record).state !== 'ready') return { reason: 'cve_needs_review', defensive: true };
  return {
    title: record.title,
    finalUrl: cveUrl(record),
    reader: 'json',
    defensive: true,
    digestItem: cveDigestItem(record),
    remediationUrls: record.remediationUrls,
  };
}

/** One article or CVE record, or the `reason` why there is none. `security` is the group of the topic. */
async function readLink(link, { security, reading }) {
  const linkedCve = cveRecordId(link.canonicalUrl);
  if (linkedCve) return readCve(linkedCve, reading);
  const page = await reading.readArticle(link.canonicalUrl, { signal: reading.signal });
  const finalUrl = canonicalizeUrl(page.finalUrl);
  // A short link can lead to a page that would not have been read.
  const redirectedCve = cveRecordId(finalUrl);
  if (redirectedCve) return readCve(redirectedCve, reading);
  const reason = unusableReason(finalUrl) ?? (page.state === 'ready' ? undefined : page.reasonCode ?? 'insufficient_content');
  if (reason) return { reason };

  const publisher = hostOf(finalUrl);
  let title = page.title || link.title;
  let { text } = page;
  const defensive = security || mentionsCve(link.url, finalUrl, link.title, title, text);
  if (defensive) {
    title = sanitizeDefensiveText(title).text || publisher;
    text = sanitizeDefensiveText(text).text;
  }
  if (charCount(text) < MIN_ARTICLE_CHARS) return { reason: 'too_short', defensive };
  return {
    title,
    finalUrl,
    reader: page.reader,
    defensive,
    digestItem: { title, publishedAt: null, facts: [`Source: ${publisher}`, `URL: ${finalUrl}`], body: text },
  };
}

/** Reads the links of one topic, one after the other. `articles` are the usable ones; every link that was tried has a status. */
async function readTopic({ topicGroup, topic, links, usable }, { ctx, reading }) {
  const security = topicGroup === 'security';
  const articles = [];
  const readsPerSite = new Map();
  let defensive = security || mentionsCve(topic.label, topic.summary, ...topic.keywords, ...topic.suggestedAngles)
    || links.some(({ url, title }) => mentionsCve(url, title));

  const read = async (link) => {
    if (reading.signal.aborted) return { reason: 'timeout' };
    if (articles.some(({ finalUrl }) => finalUrl === link.canonicalUrl)) return { reason: 'duplicate_url' };
    const reads = readsPerSite.get(link.site) ?? 0;
    if (reads === MAX_LINKS_PER_HOST) return { reason: 'host_limit' };
    readsPerSite.set(link.site, reads + 1);
    let result;
    try {
      result = await readLink(link, { security, reading });
    } catch (error) {
      // The AI wrote the links, so a bad one only drops itself. Cancelling the command stops it.
      ctx.signal?.throwIfAborted();
      return { reason: error.sourceSecurity ? 'blocked_address' : error.details?.reason ?? ctx.classifyHttpError(error) };
    }
    defensive ||= Boolean(result.defensive);
    if (result.reason) return result;
    if (articles.some(({ finalUrl }) => finalUrl === result.finalUrl)) return { reason: 'duplicate_url' };
    const sameSite = articles.filter(({ finalUrl }) => siteOf(finalUrl) === siteOf(result.finalUrl));
    return sameSite.length === MAX_LINKS_PER_HOST ? { reason: 'host_limit' } : result;
  };

  const statuses = new Map(links.filter(({ reason }) => reason).map((link) => [link, { status: 'rejected', reason: link.reason }]));
  for (const link of usable) {
    ctx.signal?.throwIfAborted();
    if (articles.length === MAX_ARTICLES) break;
    const result = await read(link);
    if (!result.reason) articles.push(result);
    statuses.set(link, result.reason ? { status: 'rejected', reason: result.reason } : { status: 'used' });
  }
  return {
    articles,
    defensive,
    links: links.filter((link) => statuses.has(link)).map((link) => ({ url: link.url, ...statuses.get(link) })),
  };
}

// ------------------------------------------------------------ snapshot ----

function topicSnapshot({ sourceKey, topicGroup, topic }, { articles, defensive, links }, { trend, fetchedAt }) {
  // These texts reach the prompt of the series planner.
  const clean = (text) => (defensive ? sanitizeDefensiveText(text).text : text);
  const label = clean(topic.label) || topic.topicKey;
  const summary = clean(topic.summary);
  const keywords = topic.keywords.map(clean).filter(Boolean);
  const enough = articles.length >= MIN_ARTICLES && new Set(articles.map(({ finalUrl }) => siteOf(finalUrl))).size >= MIN_HOSTS;
  const readers = new Set(articles.map(({ reader }) => reader));
  const reader = readers.size > 1 ? 'mixed' : [...readers][0] ?? 'none';
  const snapshot = makeSnapshot({
    sourceKey,
    kind: 'text',
    state: enough ? 'ready' : 'needs_review',
    text: formatDigest({ heading: `# Trend topic: ${label}`, items: articles.map(({ digestItem }) => digestItem) }),
    fetchedAt,
    reader,
    provenance: {
      collector: 'trend-topic',
      title: label,
      originalUrl: null,
      finalUrl: null,
      items: articles.map(({ title, finalUrl, reader: itemReader }) => (
        { title, canonicalUrl: finalUrl, publisher: hostOf(finalUrl), reader: itemReader })),
      citations: articles.flatMap(({ title, finalUrl, digestItem, remediationUrls = [] }) => [
        { url: finalUrl, title, publisher: hostOf(finalUrl), excerpt: buildExcerpt(digestItem.body) },
        ...remediationUrls.map((url) => ({ url, role: 'remediation' })),
      ]),
      links,
      defensiveOnly: defensive,
      trend: trendProvenance(trend, { score: topic.score, matchedTopicKeys: [topic.topicKey], matchedKeywords: keywords }),
      fallbackReason: null,
      reasonCode: enough ? null : 'insufficient_content',
    },
  });
  return {
    ...snapshot,
    collector: 'trend-topic',
    // Outside provenance, so no script prompt sees it by accident.
    topic: {
      topicKey: topic.topicKey,
      topicGroup,
      label,
      keywords,
      ...(summary && { summary }),
      suggestedAngles: topic.suggestedAngles.map(clean).filter(Boolean),
      trendReportId: trend.report.trendReportId,
      reportDigest: trend.reportDigest,
    },
  };
}

// ---------------------------------------------------------- collection ----

const compareTopics = ({ topic: a }, { topic: b }) => Number(b.pinned) - Number(a.pinned) || b.score - a.score
  || (a.topicKey < b.topicKey ? -1 : Number(a.topicKey > b.topicKey));

export async function collectTrendTopic(rawInput, ctx) {
  const input = normalizeTrendTopicInput(rawInput);
  const clock = ctx.clock ?? systemClock;
  const nowMs = input.referenceTimeUtc ? Date.parse(input.referenceTimeUtc) : clock.wall();
  const auto = input.trendTopic === 'auto';
  const trend = await loadTrend(ctx.config, { trendReport: input.trendReport });
  const { report } = trend;
  if (!report) throw notFound(`Trend report ${input.trendReport} not found`);
  const stale = isStale(report, nowMs);
  const warnings = [...trend.warnings, ...(stale && !auto ? [{ code: 'trend_report_stale' }] : [])];
  const dropped = [];
  const noTopic = (reason) => ({ collector: 'trend-topic', topic: null, items: [], dropped, warnings, reason });
  if (auto && stale) return noTopic('trend_report_stale');

  const topics = report.groups.flatMap(({ topicGroup, topics: list }) => list.map((topic) => ({
    topicGroup, topic, sourceKey: `${TREND_TOPIC_KEY_PREFIX}${topic.topicKey}`, ...topicLinks(topic),
  })));
  const drop = ({ sourceKey, topic }, reason) => dropped.push({ reason, sourceKey, topicKey: topic.topicKey });
  const isUsed = ({ sourceKey }) => Boolean(input.recentDays) && ctx.recentRuns({
    sourceKey, sinceMs: nowMs - input.recentDays * DAY_MS, workflowScope: input.workflowScope,
  }).length > 0;
  // The same object for every link: NVD counts its pace per context.
  const reading = { ...ctx, collector: 'trend-topic', signal: clock.deadline(ctx.signal, READING_MS) };
  const collectTopic = async (entry) => topicSnapshot(entry, await readTopic(entry, { ctx, reading }), {
    trend, fetchedAt: new Date(nowMs).toISOString(),
  });
  const answer = async (snapshot) => {
    await ctx.writeSnapshot(snapshot);
    const { topicKey, topicGroup, label, trendReportId } = snapshot.topic;
    return {
      collector: 'trend-topic',
      topic: { topicKey, topicGroup, label, trendReportId },
      items: [ctx.formatSnapshotItem(snapshot)],
      dropped,
      warnings,
    };
  };

  if (!auto) {
    const entry = topics.find(({ topic }) => topic.topicKey === input.trendTopic);
    if (!entry) throw notFound(`Trend topic ${input.trendTopic} not found in report ${report.trendReportId}`);
    if (isUsed(entry)) {
      drop(entry, 'already_used');
      return noTopic('all_topics_used');
    }
    return answer(await collectTopic(entry));
  }

  const excluded = new Set(input.excludeTopics);
  const maxRead = input.topicGroup?.includes(',') ? MAX_TOPICS_READ_GROUPS : MAX_TOPICS_READ;
  const groups = new Set(input.topicGroup?.split(',') ?? TOPIC_GROUPS);
  /** Reasons of the topics that had enough links and were passed over. */
  const passedOver = new Set();
  let topicsRead = 0;
  for (const entry of topics.filter(({ topicGroup }) => groups.has(topicGroup)).sort(compareTopics)) {
    const enoughLinks = entry.usable.length >= MIN_ARTICLES;
    const reason = excluded.has(entry.topic.topicKey) ? 'excluded' : isUsed(entry) ? 'already_used' : enoughLinks ? null : 'insufficient_links';
    if (reason) {
      drop(entry, reason);
      if (enoughLinks) passedOver.add(reason);
      continue;
    }
    if (topicsRead === maxRead || reading.signal.aborted) break;
    topicsRead += 1;
    const snapshot = await collectTopic(entry);
    ctx.check?.(snapshot);
    if (snapshot.state === 'ready') return answer(snapshot);
    drop(entry, 'insufficient_links');
  }
  if (topicsRead || !passedOver.size) return noTopic('no_topic');
  return noTopic(passedOver.has('excluded') ? 'all_topics_excluded' : 'all_topics_used');
}
