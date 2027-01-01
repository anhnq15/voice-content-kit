import { CliError } from '../cli-v1.mjs';
import { formatDigest } from '../digest.mjs';
import { systemClock } from '../../adapters/http.mjs';
import {
  MIN_ENRICHED_SNIPPET_CHARS,
  MIN_READABLE_CHARS,
  buildExcerpt,
  capDropped,
  compareCandidates,
  digestPeriod,
  fetchFeedSource,
  isAutoPeriod,
  isWithinUtcWindow,
  isoWeekBoundsUtc,
  makeSnapshot,
  normalizeFeedSpecs,
  parseItemTimestamp,
  parseNewsFeedBody,
  prepareTrendOrder,
  parseUtcIso,
  resolveReferenceClock,
  safeCanonicalItemUrl,
  validateBoundaryPolicy,
  validateLimit,
  usedSourceCheck,
  validateSortOrder,
  validateTimezone,
  validateWindowHours,
} from './common.mjs';
import { trendProvenance } from '../trends/scoring.mjs';

const ARTICLE_READING_MS = 240_000; // counted from the start of the command, waits included

function normalizeKeySegment(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new CliError('invalid_arguments', `${label} is required for weekly collector`, {
      exitCode: 2,
      retryable: false,
    });
  }
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  if (!normalized) {
    throw new CliError('invalid_arguments', `${label} must contain alphanumeric characters`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return normalized;
}

export function normalizeWeeklySourceKey(periodId, topicGroup) {
  return `weekly:${normalizeKeySegment(periodId, 'periodId')}:${normalizeKeySegment(topicGroup, 'topicGroup')}`;
}

function resolveWeeklyWindow(input, referenceClock) {
  const boundaryPolicy = validateBoundaryPolicy(input.boundaryPolicy);
  const isoWeek = isoWeekBoundsUtc(input.periodId);

  let start;
  let end;
  if (input.windowStartUtc !== undefined && input.windowStartUtc !== null && input.windowStartUtc !== '') {
    start = parseUtcIso(input.windowStartUtc, 'windowStartUtc');
  } else if (isoWeek) {
    start = { ms: isoWeek.startMs, iso: isoWeek.startIso };
  } else {
    const hours = validateWindowHours(input.windowHours, 24 * 7);
    const ms = referenceClock.ms - hours * 3_600_000;
    start = { ms, iso: new Date(ms).toISOString() };
  }

  if (input.windowEndUtc !== undefined && input.windowEndUtc !== null && input.windowEndUtc !== '') {
    end = parseUtcIso(input.windowEndUtc, 'windowEndUtc');
  } else if (isoWeek) {
    const endMs = input.clampToReference === true && referenceClock.ms < isoWeek.endMs
      ? referenceClock.ms
      : isoWeek.endMs;
    end = { ms: endMs, iso: new Date(endMs).toISOString() };
  } else {
    end = { ms: referenceClock.ms, iso: referenceClock.iso };
  }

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
    boundaryPolicy,
  };
}

const formatWeeklyDigestText = ({ periodId, topicGroup, window, keptItems }) => formatDigest({
  heading: `# Weekly Recap: ${periodId} (${topicGroup})`,
  meta: [
    `Window (UTC): ${window.windowStartUtc} to ${window.windowEndUtc}`,
    `Reference Time (UTC): ${window.referenceTimeUtc}`,
  ],
  items: keptItems.map((item) => ({
    title: item.title,
    publishedAt: item.publishedAt,
    facts: [
      `Source: ${item.publisher ?? item.feedId}`,
      `URL: ${item.finalUrl ?? item.canonicalUrl}`,
      ...(item.feedFinalUrl ?? item.feedUrl ? [`Feed: ${item.feedFinalUrl ?? item.feedUrl}`] : []),
    ],
    body: item.bodyText,
  })),
});

const windowReport = ({ referenceTimeUtc, windowStartUtc, windowEndUtc, boundaryPolicy }) => (
  { referenceTimeUtc, windowStartUtc, windowEndUtc, boundaryPolicy });

function checkMaxItems(feeds) {
  for (const { feedId, maxItems } of feeds) {
    if (maxItems !== undefined && !(Number.isInteger(maxItems) && maxItems >= 1 && maxItems <= 50)) {
      throw new CliError('invalid_arguments', `maxItems of feed ${feedId} must be an integer between 1 and 50`, {
        exitCode: 2, retryable: false,
      });
    }
  }
}

export async function collectWeekly(rawInput, ctx) {
  const readingSignal = (ctx.clock ?? systemClock).deadline(ctx.signal, ARTICLE_READING_MS);
  validateTimezone(rawInput.timezone);
  const auto = isAutoPeriod(rawInput.periodId) ? digestPeriod(rawInput) : null;
  const input = auto
    ? { ...rawInput, periodId: auto.periodId, windowStartUtc: auto.startIso, windowEndUtc: auto.endIso } : rawInput;
  const periodId = typeof input.periodId === 'string' ? input.periodId.trim() : '';
  const topicGroup = typeof input.topicGroup === 'string' ? input.topicGroup.trim() : '';
  const sourceKey = normalizeWeeklySourceKey(periodId, topicGroup);
  const referenceClock = resolveReferenceClock(input);
  const fetchedAt = referenceClock.iso;
  const window = resolveWeeklyWindow(input, referenceClock);
  const feeds = normalizeFeedSpecs(input.feeds ?? input.sources);
  checkMaxItems(feeds);
  const limit = validateLimit(input.limit, 12);
  const order = await prepareTrendOrder(
    validateSortOrder(input.sortOrder, 'published_desc', { trend: true }), input, ctx.config, referenceClock.ms,
  );
  const isReserved = await usedSourceCheck(input, ctx);
  // A digest named after its week reserves only its own key. Articles that had their own video stay in it.
  const isUsed = auto ? () => false : isReserved;
  if (auto && isReserved(sourceKey)) {
    return {
      collector: 'weekly',
      periodId,
      topicGroup,
      window: windowReport(window),
      items: [],
      sourceOutcomes: [],
      ...capDropped([{ reason: 'already_used', sourceKey }]),
      ...(order.warnings.length && { warnings: order.warnings }),
    };
  }

  const sourceOutcomes = [];
  const dropped = [];
  const rawCandidates = [];
  let seq = 0;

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
      parsed = parseNewsFeedBody(fetched);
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
      itemCount: parsed.items.length,
      keptCount: 0,
      droppedCount: 0,
      errorCode: null,
      error: null,
    };
    sourceOutcomes.push(outcome);

    for (const entry of parsed.items) {
      const urlCheck = safeCanonicalItemUrl(entry.link);
      if (!urlCheck.ok) {
        outcome.droppedCount++;
        dropped.push({
          reason: urlCheck.reason,
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: entry.title || null,
          url: entry.link || null,
          canonicalUrl: null,
          publishedAt: entry.publishedAt ?? null,
        });
        continue;
      }

      const ts = parseItemTimestamp(entry.publishedAt);
      if (!ts.ok) {
        outcome.droppedCount++;
        dropped.push({
          reason: ts.reason,
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: entry.title || null,
          url: urlCheck.originalUrl,
          canonicalUrl: urlCheck.canonicalUrl,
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
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: entry.title || null,
          url: urlCheck.originalUrl,
          canonicalUrl: urlCheck.canonicalUrl,
          publishedAt: ts.iso,
        });
        continue;
      }

      if (!entry.title) {
        outcome.droppedCount++;
        dropped.push({
          reason: 'missing_title',
          feedId: fetched.feedId,
          feedUrl: fetched.finalUrl ?? fetched.sourceUrl,
          title: null,
          url: urlCheck.originalUrl,
          canonicalUrl: urlCheck.canonicalUrl,
          publishedAt: ts.iso,
        });
        continue;
      }

      rawCandidates.push({
        _seq: seq++,
        _outcome: outcome,
        _maxItems: feed.maxItems ?? Infinity,
        _fetchArticles: feed.fetchArticles ?? input.fetchArticles ?? false,
        feedId: fetched.feedId,
        feedUrl: fetched.sourceUrl,
        feedFinalUrl: fetched.finalUrl,
        publisher: entry.publisher ?? outcome.publisher ?? fetched.name,
        title: entry.title,
        originalUrl: urlCheck.originalUrl,
        canonicalUrl: urlCheck.canonicalUrl,
        finalUrl: urlCheck.canonicalUrl,
        publishedAt: ts.iso,
        publishedMs: ts.ms,
        snippet: entry.snippet ?? '',
        reader: fetched.reader,
        fallbackReason: null,
      });
    }
  }

  // Deduplicate duplicate canonical URLs across feeds BEFORE sorting/limiting.
  const seenUrls = new Map();
  const deduped = [];
  for (const candidate of rawCandidates) {
    const existing = seenUrls.get(candidate.canonicalUrl);
    if (existing) {
      candidate._outcome.droppedCount++;
      dropped.push({
        reason: 'duplicate_url',
        feedId: candidate.feedId,
        feedUrl: candidate.feedFinalUrl ?? candidate.feedUrl,
        title: candidate.title,
        url: candidate.originalUrl,
        canonicalUrl: candidate.canonicalUrl,
        publishedAt: candidate.publishedAt,
        keptFeedId: existing.feedId,
      });
      continue;
    }
    seenUrls.set(candidate.canonicalUrl, candidate);
    deduped.push(candidate);
  }

  order.score(deduped);
  deduped.sort((a, b) => compareCandidates(a, b, order.sortOrder));

  const drop = (item, reason) => {
    item._outcome.droppedCount++;
    dropped.push({
      reason,
      feedId: item.feedId,
      feedUrl: item.feedFinalUrl ?? item.feedUrl,
      title: item.title,
      url: item.originalUrl,
      canonicalUrl: item.canonicalUrl,
      publishedAt: item.publishedAt,
    });
  };

  const keptItems = [];
  for (const item of deduped) {
    // A used article gives its place to the next one, so it is checked before the limit.
    if (isUsed(item.canonicalUrl)) {
      drop(item, 'already_used');
      continue;
    }
    if (item._outcome.keptCount >= item._maxItems) {
      drop(item, 'feed_limit_exceeded');
      continue;
    }
    if (keptItems.length >= limit) {
      drop(item, 'limit_exceeded');
      continue;
    }
    let bodyText = item.snippet;
    let finalUrl = item.canonicalUrl;
    let reader = item.reader;
    let fallbackReason = null;

    const shouldReadArticle = item._fetchArticles === true
      || (item._fetchArticles === 'if_needed' && bodyText.length < MIN_ENRICHED_SNIPPET_CHARS);
    if (shouldReadArticle && typeof ctx.readArticle === 'function') {
      let articleResult = { fallbackReason: 'time_budget' };
      try {
        readingSignal.throwIfAborted();
        articleResult = await ctx.readArticle(item.canonicalUrl, {
          rssItem: {
            title: item.title,
            link: item.canonicalUrl,
            snippet: item.snippet,
            feedUrl: item.feedFinalUrl ?? item.feedUrl,
          },
          signal: readingSignal,
        });
      } catch (error) {
        // Out of reading time, the item keeps the text of its feed. Cancelling the command still stops it.
        ctx.signal?.throwIfAborted();
        if (!readingSignal.aborted || error.sourceSecurity) throw error;
      }
      finalUrl = articleResult.finalUrl ?? finalUrl;
      reader = articleResult.reader && articleResult.reader !== 'none' ? articleResult.reader : reader;
      fallbackReason = articleResult.fallbackReason ?? null;
      if (articleResult.text) {
        bodyText = articleResult.text;
      }
    }
    if (finalUrl !== item.canonicalUrl && isUsed(finalUrl)) {
      drop(item, 'already_used');
      continue;
    }

    item._outcome.keptCount++;
    const itemCitations = [
      {
        url: finalUrl,
        title: item.title,
        publishedAt: item.publishedAt,
        ...(item.publisher ? { publisher: item.publisher } : {}),
        ...(bodyText ? { excerpt: buildExcerpt(bodyText) } : {}),
      },
      ...((item.feedFinalUrl ?? item.feedUrl)
        ? [{ url: item.feedFinalUrl ?? item.feedUrl, role: 'feed' }]
        : []),
    ];

    keptItems.push({
      title: item.title,
      publishedAt: item.publishedAt,
      publisher: item.publisher,
      feedId: item.feedId,
      feedUrl: item.feedUrl,
      feedFinalUrl: item.feedFinalUrl,
      originalUrl: item.originalUrl,
      canonicalUrl: item.canonicalUrl,
      finalUrl,
      reader,
      readerMode: reader,
      fallbackReason,
      bodyText,
      citations: itemCitations,
      ...(item.trend && { trend: trendProvenance(order.trend, item.trend) }),
    });
  }

  const healthyCount = sourceOutcomes.filter((s) => s.ok).length;
  const text = formatWeeklyDigestText({ periodId, topicGroup, window, keptItems });
  const readers = [...new Set(keptItems.map((i) => i.reader).filter(Boolean))];
  const reader = keptItems.length === 0 ? 'none' : (readers.length === 1 ? readers[0] : 'mixed');

  let state = 'ready';
  let reasonCode = null;
  if (keptItems.length === 0) {
    state = 'needs_review';
    reasonCode = healthyCount === 0 ? 'all_sources_failed'
      : (dropped.some((entry) => entry.reason === 'already_used') ? 'all_items_used' : 'no_items_in_window');
  } else if (text.length < MIN_READABLE_CHARS) {
    state = 'needs_review';
    reasonCode = 'insufficient_content';
  }

  const cut = capDropped(dropped);
  const citations = keptItems.map((item) => ({
    url: item.finalUrl,
    title: item.title,
    publishedAt: item.publishedAt,
    publisher: item.publisher,
    feedId: item.feedId,
    ...(item.feedFinalUrl ?? item.feedUrl ? { feedUrl: item.feedFinalUrl ?? item.feedUrl } : {}),
    ...(item.bodyText ? { excerpt: buildExcerpt(item.bodyText) } : {}),
  }));

  const snapshot = makeSnapshot({
    sourceKey,
    kind: 'text',
    state,
    text,
    fetchedAt,
    reader,
    provenance: {
      collector: 'weekly',
      periodId,
      topicGroup,
      ...(order.trend && { trend: trendProvenance(order.trend, ...keptItems.map((item) => item.trend)) }),
      referenceTimeUtc: window.referenceTimeUtc,
      windowStartUtc: window.windowStartUtc,
      windowEndUtc: window.windowEndUtc,
      boundaryPolicy: window.boundaryPolicy,
      originalUrl: null,
      finalUrl: null,
      citations,
      items: keptItems.map(({ bodyText: _bodyText, ...rest }) => rest),
      ...cut,
      sourceOutcomes,
      fallbackReason: null,
      reasonCode,
    },
  });

  await ctx.writeSnapshot(snapshot);
  return {
    collector: 'weekly',
    periodId,
    topicGroup,
    window: windowReport(window),
    items: [ctx.formatSnapshotItem(snapshot)],
    sourceOutcomes,
    ...cut,
    ...(order.warnings.length && { warnings: order.warnings }),
  };
}
