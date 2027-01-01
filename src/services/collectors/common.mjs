import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { extname } from 'node:path';
import ipaddr from 'ipaddr.js';
import { CliError } from '../cli-v1.mjs';
import { sha256 } from '../files.mjs';
import { parseFeedXml } from '../rss.mjs';
import { canonicalizeUrl, normalizeSourceText, SourceSecurityError } from '../source.mjs';
import { checkTemplateCapability } from '../template.mjs';
import { isStale, loadTrend, scoreItem } from '../trends/scoring.mjs';

export const MIN_READABLE_CHARS = 80;
export const MIN_ENRICHED_SNIPPET_CHARS = 600;
export const MAX_SNAPSHOT_TEXT_BYTES = 2_000_000;

export function parseUtcIso(value, fieldName) {
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms)) {
      throw new CliError('invalid_arguments', `${fieldName} must be a valid UTC timestamp`, {
        exitCode: 2,
        retryable: false,
      });
    }
    return { ms, iso: new Date(ms).toISOString() };
  }
  if (typeof value !== 'string' || !value.trim()) {
    throw new CliError('invalid_arguments', `${fieldName} must be a valid UTC ISO timestamp`, {
      exitCode: 2,
      retryable: false,
    });
  }
  const trimmed = value.trim();
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00.000Z` : trimmed;
  const ms = Date.parse(normalized);
  if (!Number.isFinite(ms)) {
    throw new CliError('invalid_arguments', `${fieldName} is not a valid timestamp: ${value}`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return { ms, iso: new Date(ms).toISOString() };
}

export function resolveReferenceClock(input = {}) {
  const raw = input.referenceTimeUtc ?? input.now ?? input.clock;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = parseUtcIso(raw, 'referenceTimeUtc');
    return { ...parsed, explicit: true };
  }
  const now = new Date();
  return { ms: now.getTime(), iso: now.toISOString(), explicit: false };
}

export function parseItemTimestamp(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: false, reason: 'missing_published_at' };
  }
  if (raw instanceof Date) {
    const ms = raw.getTime();
    return Number.isFinite(ms)
      ? { ok: true, ms, iso: new Date(ms).toISOString() }
      : { ok: false, reason: 'invalid_published_at' };
  }
  const trimmed = String(raw).trim();
  if (!trimmed) return { ok: false, reason: 'missing_published_at' };
  let candidate = trimmed
    .replace(/\bCET$/u, '+0100')
    .replace(/\bCEST$/u, '+0200')
    .replace(/\bUTC$/u, 'GMT');
  if (/^\d{4}-\d{2}-\d{2}$/.test(candidate)) {
    candidate = `${candidate}T00:00:00.000Z`;
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(candidate)) {
    // Timestamps without timezone offset (e.g. NVD API format) are UTC.
    candidate = `${candidate}Z`;
  }
  const ms = Date.parse(candidate);
  if (!Number.isFinite(ms)) {
    return { ok: false, reason: 'invalid_published_at' };
  }
  return { ok: true, ms, iso: new Date(ms).toISOString() };
}

export function validateBoundaryPolicy(raw = {}) {
  if (raw === undefined || raw === null) {
    return { includeStart: true, includeEnd: true };
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CliError('invalid_arguments', 'boundaryPolicy must be an object', {
      exitCode: 2,
      retryable: false,
    });
  }
  return {
    includeStart: raw.includeStart !== false,
    includeEnd: raw.includeEnd !== false,
  };
}

export function isWithinUtcWindow(ms, { startMs = null, endMs = null, includeStart = true, includeEnd = true }) {
  if (!Number.isFinite(ms)) return false;
  if (startMs !== null) {
    if (includeStart ? ms < startMs : ms <= startMs) return false;
  }
  if (endMs !== null) {
    if (includeEnd ? ms > endMs : ms >= endMs) return false;
  }
  return true;
}

export function isoWeekBoundsUtc(periodId) {
  const match = String(periodId ?? '').trim().match(/^(\d{4})-W(\d{2})$/i);
  if (!match) return null;
  const year = Number.parseInt(match[1], 10);
  const week = Number.parseInt(match[2], 10);
  if (week < 1 || week > 53) {
    throw new CliError('invalid_arguments', `Invalid ISO week periodId: ${periodId}`, {
      exitCode: 2,
      retryable: false,
    });
  }
  // ISO week 1 is the week containing Jan 4.
  const jan4 = new Date(Date.UTC(year, 0, 4, 0, 0, 0, 0));
  const jan4Day = (jan4.getUTCDay() + 6) % 7; // Monday = 0 .. Sunday = 6
  const week1MondayMs = jan4.getTime() - jan4Day * 86_400_000;
  const startMs = week1MondayMs + (week - 1) * 7 * 86_400_000;
  const endMs = startMs + 7 * 86_400_000 - 1;
  // Verify week 53 actually belongs to this ISO year.
  if (week === 53) {
    const thursday = new Date(startMs + 3 * 86_400_000);
    if (thursday.getUTCFullYear() !== year) {
      throw new CliError('invalid_arguments', `ISO year ${year} does not have week 53`, {
        exitCode: 2,
        retryable: false,
      });
    }
  }
  return {
    startMs,
    startIso: new Date(startMs).toISOString(),
    endMs,
    endIso: new Date(endMs).toISOString(),
  };
}

export function validateLimit(raw, defaultLimit = 20) {
  if (raw === undefined || raw === null || raw === '') return defaultLimit;
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw), 10);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
    throw new CliError('invalid_arguments', 'limit must be an integer between 1 and 500', {
      exitCode: 2,
      retryable: false,
    });
  }
  return parsed;
}

export function validateWindowHours(raw, defaultHours = 24, { allowZero = false } = {}) {
  if (raw === undefined || raw === null || raw === '') return defaultHours;
  const parsed = typeof raw === 'number' ? raw : Number(raw);
  const min = allowZero ? 0 : Number.MIN_VALUE;
  if (!Number.isFinite(parsed) || parsed < min || parsed > 24 * 366) {
    throw new CliError('invalid_arguments', `windowHours must be a valid number${allowZero ? ' >= 0' : ' > 0'}`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return parsed;
}

/** `trend` is set by the news collectors that can rank by a trend report. */
export function validateSortOrder(raw, defaultOrder = 'published_desc', { trend = false } = {}) {
  if (raw === undefined || raw === null || raw === '') return defaultOrder;
  const allowed = new Set(['published_desc', 'published_asc', 'feed_order', ...(trend ? ['trend_score'] : [])]);
  if (!allowed.has(raw)) {
    throw new CliError('invalid_arguments', `Unsupported sortOrder: ${raw}`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return raw;
}

/**
 * Sort order of one collection. For trend_score every candidate gets its `trend` score; without a
 * valid report the order falls back to published_desc and `warnings` says so.
 */
export async function prepareTrendOrder(sortOrder, input, config, nowMs) {
  if (sortOrder !== 'trend_score') return { sortOrder, warnings: [], score: () => {} };
  const trend = input.trend ?? await loadTrend(config, input);
  if (!trend.report || isStale(trend.report, nowMs)) {
    return { sortOrder: 'published_desc', warnings: [...trend.warnings, { code: 'trend_report_stale' }], score: () => {} };
  }
  return {
    sortOrder,
    trend,
    warnings: trend.warnings,
    score: (candidates) => {
      for (const item of candidates) {
        item.trend = scoreItem({ title: item.title, summary: item.snippet }, trend.report, trend.overrides);
      }
    },
  };
}

/** With `onlyNew`, the history check for one article source key. */
export async function usedSourceCheck(input, { config, isReserved }) {
  if (!input.onlyNew) return () => false;
  // History is kept per template, so without one nothing would be skipped.
  if (!input.template) {
    throw new CliError('invalid_arguments', '--only-new requires --template for the tech24, weekly and cve collectors', {
      exitCode: 2,
      retryable: false,
    });
  }
  if (!isReserved) return () => false;
  const capability = await checkTemplateCapability(input.template, config, {
    requireVideo: ['run', 'render'].includes(input.action), presentation: input.presentation,
  });
  return reservedSource(isReserved, capability, input);
}

/** Whether the history already holds a source key for this template and presentation. */
export const reservedSource = (isReserved, capability, { workflowScope, dedupPolicy }) => (sourceKey) => isReserved({
  sourceKey, templateId: capability.template, language: 'vi', presentation: capability.dedupPresentation,
  workflowScope, dedupPolicy,
});

export function safeCanonicalItemUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'missing_url' };
  }
  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'invalid_url' };
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    return { ok: false, reason: 'unsafe_url' };
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!host || host === 'localhost' || /\.(localhost|local|internal)$/i.test(host)) {
    return { ok: false, reason: 'unsafe_url' };
  }
  if (isIP(host)) {
    try {
      if (ipaddr.process(host).range() !== 'unicast') {
        return { ok: false, reason: 'unsafe_url' };
      }
    } catch {
      return { ok: false, reason: 'unsafe_url' };
    }
  }
  const canonicalUrl = canonicalizeUrl(parsed);
  return {
    ok: true,
    originalUrl: parsed.href,
    canonicalUrl,
  };
}

export function normalizeFeedSpecs(rawFeeds) {
  if (!Array.isArray(rawFeeds) || rawFeeds.length === 0) {
    throw new CliError('invalid_arguments', 'At least one approved feed/source is required', {
      exitCode: 2,
      retryable: false,
    });
  }
  return rawFeeds.map((entry, idx) => {
    if (typeof entry === 'string') {
      const trimmed = entry.trim();
      if (!trimmed) {
        throw new CliError('invalid_arguments', `Feed at index ${idx} must be a non-empty URL`, {
          exitCode: 2,
          retryable: false,
        });
      }
      return {
        feedId: `feed-${idx + 1}`,
        name: `feed-${idx + 1}`,
        publisher: null,
        url: trimmed,
        file: null,
        format: 'auto',
        topic: null,
        fetchArticles: undefined,
      };
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new CliError('invalid_arguments', `Feed at index ${idx} must be an object or URL string`, {
        exitCode: 2,
        retryable: false,
      });
    }
    const url = typeof entry.url === 'string' && entry.url.trim() ? entry.url.trim() : null;
    const file = typeof entry.file === 'string' && entry.file.trim() ? entry.file.trim() : null;
    if ((!url && !file) || (url && file)) {
      throw new CliError('invalid_arguments', `Feed at index ${idx} must specify exactly one of url or file`, {
        exitCode: 2,
        retryable: false,
      });
    }
    const feedId = String(entry.id ?? entry.feedId ?? entry.name ?? entry.publisher ?? `feed-${idx + 1}`).trim() || `feed-${idx + 1}`;
    return {
      feedId,
      name: String(entry.name ?? entry.publisher ?? feedId).trim(),
      publisher: typeof entry.publisher === 'string' && entry.publisher.trim() ? entry.publisher.trim() : null,
      url,
      file,
      format: typeof entry.format === 'string' ? entry.format.toLowerCase() : 'auto',
      topic: typeof entry.topic === 'string' && entry.topic.trim() ? entry.topic.trim() : null,
      fetchArticles: entry.fetchArticles,
    };
  });
}

function detectFormat(preferredFormat, contentType, body, filePath) {
  if (preferredFormat && preferredFormat !== 'auto') return preferredFormat;
  if (contentType && /json/i.test(contentType)) return 'json';
  if (filePath && extname(filePath).toLowerCase() === '.json') return 'json';
  const trimmed = String(body ?? '').replace(/^\uFEFF/, '').trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return 'json';
  if (/<feed\b/i.test(trimmed)) return 'atom';
  return 'rss';
}

export async function fetchFeedSource(feed, ctx, { fetchedAt }) {
  ctx.signal?.throwIfAborted();
  if (feed.file) {
    try {
      const { candidate, content } = await ctx.readLocalFile(
        feed.file,
        ['.xml', '.rss', '.atom', '.json'],
        'Collector feed file',
      );
      const format = detectFormat(feed.format, '', content, candidate);
      return {
        ok: true,
        feedId: feed.feedId,
        name: feed.name,
        publisher: feed.publisher,
        sourceUrl: null,
        finalUrl: null,
        feedFile: candidate,
        fetchedAt,
        format,
        reader: format === 'json' ? 'json' : 'rss',
        body: content,
      };
    } catch (error) {
      if (error instanceof SourceSecurityError) throw error;
      return {
        ok: false,
        feedId: feed.feedId,
        name: feed.name,
        publisher: feed.publisher,
        sourceUrl: null,
        finalUrl: null,
        feedFile: feed.file,
        fetchedAt,
        errorCode: error?.code === 'ENOENT' ? 'file_not_found' : 'file_read_error',
        error: error.message,
      };
    }
  }

  let originalUrl = feed.url;
  try {
    originalUrl = canonicalizeUrl(feed.url);
  } catch {
    // Let fetchPage validate and raise SourceSecurityError for malformed URL.
  }

  try {
    const page = await ctx.fetchPage(feed.url, { signal: ctx.signal });
    const finalUrl = canonicalizeUrl(page.finalUrl);
    const format = detectFormat(feed.format, page.type, page.body, null);
    return {
      ok: true,
      feedId: feed.feedId,
      name: feed.name,
      publisher: feed.publisher,
      sourceUrl: originalUrl,
      finalUrl,
      feedFile: null,
      fetchedAt,
      format,
      reader: format === 'json' ? 'json' : 'rss',
      body: page.body,
    };
  } catch (error) {
    if (error instanceof SourceSecurityError) throw error;
    if (ctx.signal?.aborted) throw error;
    return {
      ok: false,
      feedId: feed.feedId,
      name: feed.name,
      publisher: feed.publisher,
      sourceUrl: originalUrl,
      finalUrl: null,
      feedFile: null,
      fetchedAt,
      errorCode: ctx.classifyHttpError ? ctx.classifyHttpError(error) : 'http_error',
      error: error?.message ?? 'Feed fetch failed',
    };
  }
}

export function parseNewsFeedBody(fetched) {
  if (fetched.format === 'json') {
    const data = JSON.parse(fetched.body);
    const list = Array.isArray(data)
      ? data
      : (Array.isArray(data?.items)
        ? data.items
        : (Array.isArray(data?.entries)
          ? data.entries
          : (Array.isArray(data?.articles) ? data.articles : null)));
    if (!list) throw new Error('JSON feed must be an array or contain items/entries/articles array');
    return {
      format: 'json',
      feedTitle: typeof data?.title === 'string' ? normalizeSourceText(data.title) : fetched.name,
      items: list.map((item) => ({
        title: normalizeSourceText(item?.title ?? item?.headline ?? ''),
        link: typeof (item?.url ?? item?.link) === 'string' ? String(item.url ?? item.link).trim() : '',
        guid: typeof (item?.guid ?? item?.id) === 'string' ? String(item.guid ?? item.id).trim() : '',
        publishedAt: item?.publishedAt ?? item?.published ?? item?.pubDate ?? item?.date ?? null,
        snippet: normalizeSourceText(item?.snippet ?? item?.summary ?? item?.description ?? item?.content ?? ''),
        publisher: typeof item?.publisher === 'string' && item.publisher.trim()
          ? item.publisher.trim()
          : (fetched.publisher ?? (typeof data?.publisher === 'string' ? data.publisher.trim() : null)),
      })),
    };
  }

  const parsed = parseFeedXml(fetched.body);
  return {
    format: parsed.format,
    feedTitle: parsed.title || fetched.name,
    items: parsed.items.map((item) => ({
      ...item,
      publisher: fetched.publisher ?? (parsed.title || fetched.name),
    })),
  };
}

export function buildExcerpt(text, maxLen = 280) {
  const clean = normalizeSourceText(text);
  if (!clean) return '';
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 3)}...` : clean;
}

export function makeSnapshot({
  sourceKey,
  kind,
  state,
  text,
  fetchedAt,
  reader,
  provenance,
}) {
  const normalizedText = normalizeSourceText(text);
  const textBytes = Buffer.byteLength(normalizedText, 'utf8');
  if (textBytes > MAX_SNAPSHOT_TEXT_BYTES) {
    throw new Error('Normalized source exceeds byte limit');
  }
  const sourceHash = sha256(normalizedText);
  return {
    schemaVersion: 1,
    snapshotId: `snap-${randomUUID()}`,
    sourceKey,
    kind,
    state,
    sourceHash,
    sha256: sourceHash,
    textBytes,
    fetchedAt,
    reader,
    provenance: {
      fetchedAt,
      reader,
      readerMode: reader,
      ...provenance,
    },
    text: normalizedText,
  };
}

export function compareCandidates(a, b, sortOrder) {
  if (sortOrder === 'feed_order') {
    return (a._seq ?? 0) - (b._seq ?? 0);
  }
  if (sortOrder === 'trend_score') {
    // Pinned matches, then other matches by score; the rest and all ties fall through to newest first.
    const rank = ({ trend }) => (trend.pinned ? 2 : Number(trend.matchedTopicKeys.length > 0));
    const trendCmp = rank(b) - rank(a) || b.trend.score - a.trend.score;
    if (trendCmp !== 0) return trendCmp;
  }
  const timeCmp = sortOrder === 'published_asc'
    ? (a.publishedMs - b.publishedMs)
    : (b.publishedMs - a.publishedMs);
  if (timeCmp !== 0) return timeCmp;
  const keyA = a.canonicalUrl ?? a.cveId ?? '';
  const keyB = b.canonicalUrl ?? b.cveId ?? '';
  if (keyA !== keyB) return keyA.localeCompare(keyB);
  const titleCmp = String(a.title ?? '').localeCompare(String(b.title ?? ''));
  if (titleCmp !== 0) return titleCmp;
  return String(a.feedId ?? '').localeCompare(String(b.feedId ?? ''));
}
