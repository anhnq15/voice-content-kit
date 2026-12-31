import { CliError } from '../cli-v1.mjs';
import { canonicalizeUrl, normalizeSourceText } from '../source.mjs';
import {
  MIN_ENRICHED_SNIPPET_CHARS,
  MIN_READABLE_CHARS,
  buildExcerpt,
  compareCandidates,
  fetchFeedSource,
  isWithinUtcWindow,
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

function resolveTech24Window(input, referenceClock) {
  const boundaryPolicy = validateBoundaryPolicy(input.boundaryPolicy);
  const windowHours = validateWindowHours(input.windowHours, 24);
  const end = (input.windowEndUtc !== undefined && input.windowEndUtc !== null && input.windowEndUtc !== '')
    ? parseUtcIso(input.windowEndUtc, 'windowEndUtc')
    : { ms: referenceClock.ms, iso: referenceClock.iso };
  const start = (input.windowStartUtc !== undefined && input.windowStartUtc !== null && input.windowStartUtc !== '')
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
    windowHours,
    boundaryPolicy,
  };
}

function formatTech24ItemText({ title, publishedAt, publisher, feedId, url, bodyText }) {
  if (!bodyText) return '';
  return normalizeSourceText([
    title,
    '',
    `Published (UTC): ${publishedAt}`,
    `Source: ${publisher ?? feedId}`,
    `URL: ${url}`,
    '',
    bodyText,
  ].join('\n'));
}

export async function collectTech24(input, ctx) {
  const referenceClock = resolveReferenceClock(input);
  const fetchedAt = referenceClock.iso;
  const window = resolveTech24Window(input, referenceClock);
  const feeds = normalizeFeedSpecs(input.feeds ?? input.sources);
  const limit = validateLimit(input.limit, 20);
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
        topic: feed.topic ?? null,
        title: entry.title,
        originalUrl: urlCheck.originalUrl,
        canonicalUrl: urlCheck.canonicalUrl,
        publishedAt: ts.iso,
        publishedMs: ts.ms,
        snippet: entry.snippet ?? '',
        reader: fetched.reader,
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

  const items = [];
  for (const item of deduped) {
    // A used article gives its place to the next one, so it is checked before the limit.
    if (isUsed(item.canonicalUrl)) {
      drop(item, 'already_used');
      continue;
    }
    if (items.length >= limit) {
      drop(item, 'limit_exceeded');
      continue;
    }
    let bodyText = normalizeSourceText(item.snippet);
    let finalUrl = item.canonicalUrl;
    let reader = item.reader;
    let fallbackReason = null;
    let articleAttempts;
    let articleReasonCode = null;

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
      finalUrl = articleResult.finalUrl ? canonicalizeUrl(articleResult.finalUrl) : finalUrl;
      reader = articleResult.reader;
      fallbackReason = articleResult.fallbackReason ?? null;
      articleAttempts = articleResult.attempts;
      articleReasonCode = articleResult.reasonCode ?? null;
      bodyText = normalizeSourceText(articleResult.text ?? '');
    }
    // The source key is the final URL, known only after a redirect.
    if (finalUrl !== item.canonicalUrl && isUsed(finalUrl)) {
      drop(item, 'already_used');
      continue;
    }

    const sufficientBody = bodyText.length >= MIN_READABLE_CHARS;
    const state = sufficientBody ? 'ready' : 'needs_review';
    const effectiveReader = sufficientBody ? reader : (reader === 'none' ? 'none' : reader);
    const reasonCode = state === 'ready'
      ? null
      : (articleReasonCode ?? (bodyText ? 'insufficient_rss_snippet' : 'missing_rss_snippet'));
    const text = sufficientBody
      ? formatTech24ItemText({
        title: item.title,
        publishedAt: item.publishedAt,
        publisher: item.publisher,
        feedId: item.feedId,
        url: finalUrl,
        bodyText,
      })
      : bodyText;

    const citations = [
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

    const snapshot = makeSnapshot({
      sourceKey: finalUrl,
      kind: 'url',
      state,
      text,
      fetchedAt,
      reader: effectiveReader,
      provenance: {
        collector: 'tech24',
        title: item.title,
        publishedAt: item.publishedAt,
        publisher: item.publisher,
        ...(item.topic ? { topic: item.topic } : {}),
        ...(item.trend && { trend: trendProvenance(order.trend, item.trend) }),
        feedId: item.feedId,
        ...(item.feedUrl ? { feedUrl: item.feedUrl } : {}),
        ...(item.feedFinalUrl ? { feedFinalUrl: item.feedFinalUrl } : {}),
        originalUrl: item.originalUrl,
        canonicalUrl: item.canonicalUrl,
        finalUrl,
        referenceTimeUtc: window.referenceTimeUtc,
        windowStartUtc: window.windowStartUtc,
        windowEndUtc: window.windowEndUtc,
        windowHours: window.windowHours,
        boundaryPolicy: window.boundaryPolicy,
        citations,
        fallbackReason,
        reasonCode,
        ...(articleAttempts ? { attempts: articleAttempts } : {}),
      },
    });

    await ctx.writeSnapshot(snapshot);
    item._outcome.keptCount++;
    items.push(ctx.formatSnapshotItem(snapshot));
  }

  return {
    collector: 'tech24',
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
    ...(order.warnings.length && { warnings: order.warnings }),
  };
}
