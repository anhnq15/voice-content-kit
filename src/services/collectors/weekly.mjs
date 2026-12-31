import { CliError } from '../cli-v1.mjs';
import { normalizeSourceText } from '../source.mjs';
import {
  MIN_ENRICHED_SNIPPET_CHARS,
  MIN_READABLE_CHARS,
  buildExcerpt,
  compareCandidates,
  fetchFeedSource,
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
  validateWindowHours,
} from './common.mjs';
import { trendProvenance } from '../trends/scoring.mjs';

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

function formatWeeklyDigestText({ periodId, topicGroup, window, keptItems }) {
  if (!keptItems.length) return '';
  const lines = [
    `# Weekly Recap: ${periodId} (${topicGroup})`,
    `Window (UTC): ${window.windowStartUtc} to ${window.windowEndUtc}`,
    `Reference Time (UTC): ${window.referenceTimeUtc}`,
    '',
    `## Selected Items (${keptItems.length})`,
  ];
  keptItems.forEach((item, index) => {
    lines.push(`${index + 1}. ${item.title}`);
    lines.push(`   - Published (UTC): ${item.publishedAt}`);
    lines.push(`   - Source: ${item.publisher ?? item.feedId}`);
    lines.push(`   - URL: ${item.finalUrl ?? item.canonicalUrl}`);
    if (item.feedFinalUrl ?? item.feedUrl) {
      lines.push(`   - Feed: ${item.feedFinalUrl ?? item.feedUrl}`);
    }
    if (item.bodyText) {
      lines.push(`   - Summary: ${item.bodyText}`);
    }
    lines.push('');
  });
  return normalizeSourceText(lines.join('\n'));
}

export async function collectWeekly(input, ctx) {
  const periodId = typeof input.periodId === 'string' ? input.periodId.trim() : '';
  const topicGroup = typeof input.topicGroup === 'string' ? input.topicGroup.trim() : '';
  const sourceKey = normalizeWeeklySourceKey(periodId, topicGroup);
  const referenceClock = resolveReferenceClock(input);
  const fetchedAt = referenceClock.iso;
  const window = resolveWeeklyWindow(input, referenceClock);
  const feeds = normalizeFeedSpecs(input.feeds ?? input.sources);
  const limit = validateLimit(input.limit, 12);
  const order = await prepareTrendOrder(
    validateSortOrder(input.sortOrder, 'published_desc', { trend: true }), input, ctx.config, referenceClock.ms,
  );
  const isUsed = await usedSourceCheck(input, ctx);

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
      const articleResult = await ctx.readArticle(item.canonicalUrl, {
        rssItem: {
          title: item.title,
          link: item.canonicalUrl,
          snippet: item.snippet,
          feedUrl: item.feedFinalUrl ?? item.feedUrl,
        },
        signal: ctx.signal,
      });
      finalUrl = articleResult.finalUrl ?? finalUrl;
      reader = articleResult.reader !== 'none' ? articleResult.reader : reader;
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
      dropped,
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
    window: {
      referenceTimeUtc: window.referenceTimeUtc,
      windowStartUtc: window.windowStartUtc,
      windowEndUtc: window.windowEndUtc,
      boundaryPolicy: window.boundaryPolicy,
    },
    items: [ctx.formatSnapshotItem(snapshot)],
    sourceOutcomes,
    dropped,
    ...(order.warnings.length && { warnings: order.warnings }),
  };
}
