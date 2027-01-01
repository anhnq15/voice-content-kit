import { randomUUID } from 'node:crypto';
import { load } from 'cheerio';
import { CliError } from '../cli-v1.mjs';
import { sha256 } from '../files.mjs';
import { checkTemplateCapability } from '../template.mjs';
import { contentProfile } from '../content-profile.mjs';
import { normalizeWorkflowScope } from '../history-store.mjs';
import { hasShowableInstall, trendingReadmeReady } from '../trending-editorial.mjs';
import { reservedSource, validateSortOrder } from './common.mjs';

export const DEFAULT_TRENDING_BASE_URL = 'https://github.com/trending';
export const DEFAULT_README_BASE_URL = 'https://raw.githubusercontent.com';
export const DEFAULT_WINDOWS = Object.freeze(['daily', 'weekly', 'monthly']);
const LANGUAGE_WINDOWS = ['daily:python', 'daily:typescript', 'daily:javascript', 'daily:rust', 'daily:go',
  'weekly:python', 'weekly:typescript'];
export const DEFAULT_LIMIT = 5;
export const DEFAULT_MIN_READABLE_CHARS = 80;
export const DEFAULT_MIN_DESCRIPTION_CHARS = 80;
export const DEFAULT_README_PATHS = Object.freeze([
  'HEAD/README.md',
  'main/README.md',
  'master/README.md',
]);

/** The only `--angle` today: collect repositories for an install guide. */
const HOWTO_ANGLE = 'repo-howto';
const DEFAULT_RECENT_DAYS = 7;
const MAX_RECENT_DAYS = 90;
const MAX_ANGLE_READMES = 15;
const DAY_MS = 86_400_000;

const OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9._-]{0,38})$/;
const REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const WINDOW_SPEC_RE = /^(daily|weekly|monthly)(?::([a-zA-Z0-9+#._-]{1,40}))?$/i;
const RESERVED_OWNERS = new Set([
  'trending', 'sponsors', 'features', 'topics', 'explore', 'marketplace',
  'login', 'signup', 'settings', 'organizations', 'orgs', 'users',
  'search', 'notifications', 'pulls', 'issues', 'about', 'pricing',
]);

function normalizeText(text) {
  return String(text ?? '')
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .normalize('NFC')
    .trim();
}

export function canonicalizeGitHubRepo(input) {
  let rawOwner;
  let rawRepo;

  if (input && typeof input === 'object' && !Array.isArray(input)) {
    rawOwner = typeof input.owner === 'string' ? input.owner.trim() : '';
    rawRepo = typeof input.repo === 'string' ? input.repo.trim() : '';
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (!trimmed) return null;

    let pathname = trimmed;
    if (/^https?:\/\//i.test(trimmed)) {
      let parsed;
      try {
        parsed = new URL(trimmed);
      } catch {
        return null;
      }
      pathname = parsed.pathname;
    } else {
      pathname = trimmed.split(/[?#]/, 1)[0];
    }

    const cleaned = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length !== 2) return null;
    [rawOwner, rawRepo] = parts;
  } else {
    return null;
  }

  rawRepo = rawRepo.replace(/\.git$/i, '');
  if (!OWNER_RE.test(rawOwner) || !REPO_RE.test(rawRepo)) return null;

  const owner = rawOwner.toLowerCase();
  const repo = rawRepo.toLowerCase();
  if (RESERVED_OWNERS.has(owner)) return null;

  return {
    owner,
    repo,
    displayOwner: rawOwner,
    displayRepo: rawRepo,
    displayName: `${rawOwner}/${rawRepo}`,
    sourceKey: `github:${owner}/${repo}`,
    canonicalUrl: `https://github.com/${owner}/${repo}`,
  };
}

export function normalizeWindows(windowsInput, defaultLanguage = null) {
  const normalizedLang = typeof defaultLanguage === 'string' && defaultLanguage.trim() && defaultLanguage.trim().toLowerCase() !== 'all'
    ? defaultLanguage.trim().toLowerCase()
    : null;

  let rawList;
  if (windowsInput === undefined || windowsInput === null || windowsInput === '') {
    rawList = [...DEFAULT_WINDOWS];
  } else if (typeof windowsInput === 'string') {
    rawList = windowsInput.split(',').map((item) => item.trim()).filter(Boolean);
  } else if (Array.isArray(windowsInput)) {
    rawList = windowsInput.map((item) => (typeof item === 'string' ? item.trim() : '')).filter(Boolean);
  } else {
    throw new CliError('invalid_arguments', 'GitHub Trending windows must be a comma-separated string or array', {
      exitCode: 2,
      retryable: false,
    });
  }

  if (!rawList.length) {
    throw new CliError('invalid_arguments', 'At least one GitHub Trending window is required', {
      exitCode: 2,
      retryable: false,
    });
  }

  const out = [];
  const seen = new Set();
  for (const raw of rawList) {
    const match = raw.match(WINDOW_SPEC_RE);
    if (!match) {
      throw new CliError(
        'invalid_arguments',
        `Unsupported GitHub Trending window: ${raw}. Expected daily, weekly, monthly, or <since>:<language>`,
        { exitCode: 2, retryable: false },
      );
    }
    const since = match[1].toLowerCase();
    const language = match[2] ? match[2].toLowerCase() : normalizedLang;
    const windowLabel = match[2] ? `${since}:${language}` : since;
    const dedupKey = `${since}:${language ?? '*'}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    out.push({ window: windowLabel, since, language });
  }
  return out;
}

function assertHttpBaseUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new CliError('invalid_arguments', `${label} must be a valid HTTP(S) URL`, {
      exitCode: 2,
      retryable: false,
    });
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new CliError('invalid_arguments', `${label} must be HTTP(S) without credentials`, {
      exitCode: 2,
      retryable: false,
    });
  }
  return parsed;
}

export function buildTrendingWindowUrl(baseUrl, { since, language = null }) {
  const url = assertHttpBaseUrl(baseUrl, 'trendingBaseUrl');
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  if (language && language !== 'all') {
    url.pathname = `${trimmedPath}/${encodeURIComponent(language.toLowerCase())}`;
  } else {
    url.pathname = trimmedPath || '/';
  }
  url.searchParams.set('since', since);
  url.hash = '';
  return url.href;
}

export function buildReadmeCandidateUrls(readmeBaseUrl, { owner, repo, readmePaths = DEFAULT_README_PATHS }) {
  const url = assertHttpBaseUrl(readmeBaseUrl, 'readmeBaseUrl');
  const basePath = url.pathname.replace(/\/+$/, '');
  const prefix = `${url.origin}${basePath}`;
  return readmePaths.map((relPath) => `${prefix}/${owner}/${repo}/${relPath}`);
}

const STARS_GAINED_RE = /(?<![\d.,])(\d[\d,.]*)\s+stars?\s+(today|this\s+week|this\s+month)\b/iu;
const STARS_WINDOWS = { today: 'daily', 'this week': 'weekly', 'this month': 'monthly' };

/** `{ starsGained, starsWindow }` from text such as "1,251 stars today"; empty when the row has none. */
function starsGained($, row) {
  const rest = row.clone();
  rest.find('h2, p').remove(); // a name or description can hold the same words
  const match = rest.text().match(STARS_GAINED_RE);
  if (!match) return {};
  return {
    starsGained: Number.parseInt(match[1].replace(/[^0-9]/g, ''), 10),
    starsWindow: STARS_WINDOWS[match[2].toLowerCase().replace(/\s+/g, ' ')],
  };
}

export function parseGitHubTrendingHtml(html) {
  const $ = load(String(html ?? ''));
  const items = [];
  $('article.Box-row').each((index, element) => {
    const row = $(element);
    const href = row.find('h2 a').first().attr('href') || '';
    const canonical = canonicalizeGitHubRepo(href);
    if (!canonical) return;

    const description = normalizeText(row.find('p').first().text()).replace(/\s+/g, ' ').trim();
    const language = normalizeText(row.find('[itemprop="programmingLanguage"]').first().text()) || null;
    const count = (suffix) => {
      const digits = row.find(`a[href$="/${suffix}"]`).first().text().replace(/[^0-9]/g, '');
      return digits ? Number.parseInt(digits, 10) : null;
    };
    const stars = count('stargazers') ?? 0;
    const forks = count('forks');

    items.push({
      ...canonical,
      rank: index + 1,
      description,
      language,
      stars,
      ...(forks !== null && { forks }),
      ...starsGained($, row),
      rawHref: href.trim(),
    });
  });
  return items;
}

const invalid = (message) => new CliError('invalid_arguments', message, { exitCode: 2, retryable: false });

/** The fields an `angle` adds to a normalized input; none without one, so older requests keep their payload. */
function normalizeAngle({ angle, workflowScope, recentDays }) {
  if (angle === undefined || angle === null) {
    if (recentDays !== undefined) throw invalid('--recent-days requires --angle');
    return {};
  }
  if (angle !== HOWTO_ANGLE) throw invalid(`--angle must be ${HOWTO_ANGLE}`);
  const scope = normalizeWorkflowScope(workflowScope);
  if (scope === 'default') throw invalid('--angle requires --workflow-scope other than default');
  const days = recentDays === undefined ? DEFAULT_RECENT_DAYS
    : typeof recentDays === 'string' && /^\d+$/.test(recentDays.trim()) ? Number.parseInt(recentDays.trim(), 10) : recentDays;
  if (!Number.isInteger(days) || days < 0 || days > MAX_RECENT_DAYS) {
    throw invalid(`--recent-days must be an integer between 0 and ${MAX_RECENT_DAYS}`);
  }
  return { angle, workflowScope: scope, recentDays: days };
}

export function normalizeGitHubTrendingInput(input = {}, config = {}) {
  // GitHub Trending keeps its own order; trend_score is rejected like any unknown sort order.
  validateSortOrder(input.sortOrder);
  const cfg = config?.source?.githubTrending ?? {};
  const rawLimit = input.limit ?? cfg.limit ?? DEFAULT_LIMIT;
  const limit = typeof rawLimit === 'string' && /^\d+$/.test(rawLimit.trim())
    ? Number.parseInt(rawLimit.trim(), 10)
    : rawLimit;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new CliError('invalid_arguments', 'GitHub Trending limit must be an integer between 1 and 50', {
      exitCode: 2,
      retryable: false,
    });
  }

  const rawLanguage = input.language !== undefined ? input.language : cfg.language;
  const language = typeof rawLanguage === 'string' && rawLanguage.trim() && rawLanguage.trim().toLowerCase() !== 'all'
    ? rawLanguage.trim().toLowerCase()
    : null;

  const fallback = language ? DEFAULT_WINDOWS : [...DEFAULT_WINDOWS, ...LANGUAGE_WINDOWS];
  const requestedWindows = input.windows !== undefined ? input.windows : cfg.windows;
  const windows = normalizeWindows(requestedWindows ?? fallback, language);
  const trendingBaseUrl = assertHttpBaseUrl(
    input.trendingBaseUrl ?? cfg.trendingBaseUrl ?? DEFAULT_TRENDING_BASE_URL,
    'trendingBaseUrl',
  ).href.replace(/\/+$/, '');
  const readmeBaseUrl = assertHttpBaseUrl(
    input.readmeBaseUrl ?? cfg.readmeBaseUrl ?? DEFAULT_README_BASE_URL,
    'readmeBaseUrl',
  ).href.replace(/\/+$/, '');

  const minReadableChars = Number.isInteger(input.minReadableChars)
    ? input.minReadableChars
    : (Number.isInteger(cfg.minReadableChars) ? cfg.minReadableChars : DEFAULT_MIN_READABLE_CHARS);
  const minDescriptionChars = Number.isInteger(input.minDescriptionChars)
    ? input.minDescriptionChars
    : (Number.isInteger(cfg.minDescriptionChars) ? cfg.minDescriptionChars : DEFAULT_MIN_DESCRIPTION_CHARS);

  const readmePaths = Array.isArray(input.readmePaths) && input.readmePaths.length
    ? input.readmePaths.map((p) => String(p).replace(/^\/+/, ''))
    : [...DEFAULT_README_PATHS];

  const template = typeof input.template === 'string' && input.template.trim() ? input.template.trim() : null;
  const action = typeof input.action === 'string' && input.action.trim() ? input.action.trim() : null;

  return {
    windows,
    language,
    limit,
    trendingBaseUrl,
    readmeBaseUrl,
    minReadableChars,
    minDescriptionChars,
    readmePaths,
    template,
    action,
    ...(input.presentation && { presentation: input.presentation }),
    ...(input.onlyNew && input.chibiProfileHash && { chibiProfileHash: input.chibiProfileHash }),
    ...(input.onlyNew && { onlyNew: true, workflowScope: input.workflowScope, dedupPolicy: input.dedupPolicy }),
    ...normalizeAngle(input),
  };
}

/**
 * Read one Trending page. Resolves to { entry, candidates }: `entry` is the record for the provenance, and a
 * page that could not be read has the status `error` and no candidates.
 */
export async function readTrendingWindow(spec, { trendingBaseUrl }, { readPageSafe, classifyHttpError, canonicalizeUrl, now, signal }) {
  const url = buildTrendingWindowUrl(trendingBaseUrl, spec);
  const entry = { window: spec.window, since: spec.since, language: spec.language, url, finalUrl: null, fetchedAt: new Date(now()).toISOString() };
  const counts = { candidatesFound: 0, newCandidatesAdded: 0, duplicatesSkipped: 0 };
  let page;
  try {
    page = await readPageSafe(url, signal);
  } catch (error) {
    if (error?.sourceSecurity === true || error?.name === 'SourceSecurityError') {
      throw error;
    }
    signal?.throwIfAborted();
    return { entry: { ...entry, status: 'error', ...counts, errorCode: classifyHttpError(error), error: error.message }, candidates: [] };
  }
  const candidates = parseGitHubTrendingHtml(page.body);
  return {
    entry: { ...entry, finalUrl: canonicalizeUrl(page.finalUrl ?? url), status: 'ok', ...counts, candidatesFound: candidates.length },
    candidates,
  };
}

/** Fail when no Trending page at all could be read. */
export function assertWindowRead(collector, windows) {
  if (windows.length > 0 && windows.every((entry) => entry.status === 'error')) {
    throw new CliError('collector_fetch_failed', 'All configured GitHub Trending windows failed to fetch', {
      exitCode: 4,
      retryable: true,
      details: { collector, windows },
    });
  }
}

/** What a snapshot keeps about the repository of a Trending row. */
export const repoProvenance = (candidate) => ({
  owner: candidate.owner,
  repo: candidate.repo,
  displayName: candidate.displayName,
  url: candidate.canonicalUrl,
  language: candidate.language,
  stars: candidate.stars,
  ...(candidate.forks !== undefined && { forks: candidate.forks }),
  ...(candidate.starsGained !== undefined && { starsGained: candidate.starsGained, starsWindow: candidate.starsWindow }),
  description: candidate.description,
});

export async function fetchRepoReadme(candidate, normalized, ctx) {
  const { readPageSafe, extractHtml, classifyHttpError, canonicalizeUrl, signal } = ctx;
  const urls = buildReadmeCandidateUrls(normalized.readmeBaseUrl, {
    owner: candidate.owner,
    repo: candidate.repo,
    readmePaths: normalized.readmePaths,
  });

  const attempts = [];
  let readmeText = null;
  let readmeUrl = null;
  let partialReadme = '';
  let failureReason = null;

  for (const candidateUrl of urls) {
    signal?.throwIfAborted();
    try {
      const page = await readPageSafe(candidateUrl, signal);
      const finalUrl = canonicalizeUrl(page.finalUrl ?? candidateUrl);
      let extracted = '';
      if (!page.type || page.type === 'text/plain' || page.type === 'text/markdown' || page.type === 'text/x-markdown') {
        extracted = normalizeText(page.body);
      } else if (page.type === 'text/html' || page.type === 'application/xhtml+xml') {
        extracted = normalizeText(extractHtml(page.body).text);
      } else {
        failureReason = 'unsupported_content_type';
        attempts.push({ url: candidateUrl, ok: false, reason: failureReason });
        break;
      }

      if (!extracted) {
        failureReason = 'empty_readme';
        attempts.push({ url: candidateUrl, ok: false, reason: failureReason });
        break;
      }
      if (extracted.length < normalized.minReadableChars) {
        partialReadme = extracted;
        failureReason = 'thin_readme';
        attempts.push({ url: candidateUrl, ok: false, reason: failureReason });
        break;
      }

      readmeText = extracted;
      readmeUrl = finalUrl;
      attempts.push({ url: candidateUrl, ok: true, finalUrl });
      break;
    } catch (error) {
      if (error?.sourceSecurity === true || error?.name === 'SourceSecurityError') {
        throw error;
      }
      signal?.throwIfAborted();
      const reason = classifyHttpError(error);
      failureReason = reason;
      attempts.push({ url: candidateUrl, ok: false, reason });
      if (reason === 'http_404') continue;
      break;
    }
  }

  return { readmeText, readmeUrl, partialReadme, failureReason, attempts };
}

export async function collectGitHubTrending(input, ctx) {
  const {
    config,
    snapshotsDir,
    writeVerifiedSnapshot,
    formatSnapshotItem,
    buildExcerpt,
    pageLimit,
    isReserved,
    recentRuns,
    now,
    check,
    signal,
  } = ctx;

  signal?.throwIfAborted();
  const normalized = normalizeGitHubTrendingInput(input, config);
  const video = ['run', 'render'].includes(normalized.action);
  const collectionFetchedAt = new Date().toISOString();

  let selection = null;
  if (normalized.template || normalized.action) {
    const capability = normalized.template
      ? await checkTemplateCapability(normalized.template, config, { requireVideo: video, presentation: normalized.presentation })
      : null;
    // Match the presentation key used by the render reservation, including uploaded images.
    if (capability?.available && normalized.chibiProfileHash) {
      capability.dedupPresentation = { chibi: true, chibiProfileHash: normalized.chibiProfileHash };
    }
    selection = {
      template: normalized.template,
      action: normalized.action,
      ...(capability ? { capability } : {}),
    };
  }

  const seen = new Set();
  const items = [];
  const windowsProvenance = [];
  let readyCount = 0;
  let alreadyUsedCount = 0;
  let recentlyUsedCount = 0;
  let angleMismatchCount = 0;
  let readmesRead = 0;
  const recentSinceMs = normalized.recentDays ? now() - normalized.recentDays * DAY_MS : null;
  const exhausted = () => readyCount >= normalized.limit || (normalized.angle && readmesRead >= MAX_ANGLE_READMES);

  for (const spec of normalized.windows) {
    signal?.throwIfAborted();
    if (exhausted()) break;

    const { entry: windowEntry, candidates } = await readTrendingWindow(spec, normalized, ctx);
    windowsProvenance.push(windowEntry);

    for (const candidate of candidates) {
      signal?.throwIfAborted();
      if (exhausted()) break;
      if (seen.has(candidate.sourceKey)) {
        windowEntry.duplicatesSkipped += 1;
        continue;
      }
      seen.add(candidate.sourceKey);
      windowEntry.newCandidatesAdded += 1;
      if (normalized.onlyNew && selection?.capability?.githubTrendingEditorial
          && isReserved && reservedSource(isReserved, selection.capability, normalized)(candidate.sourceKey)) {
        alreadyUsedCount += 1;
        continue;
      }

      if (recentSinceMs !== null && recentRuns?.({
        sourceKey: candidate.sourceKey, sinceMs: recentSinceMs, excludeWorkflowScope: normalized.workflowScope,
      }).length) {
        recentlyUsedCount += 1;
        continue;
      }

      readmesRead += 1;
      const itemFetchedAt = new Date().toISOString();
      const readme = await fetchRepoReadme(candidate, normalized, ctx);

      let state;
      let reader;
      let text;
      let fallbackReason = null;
      let reasonCode = null;

      if (readme.readmeText) {
        state = 'ready';
        reader = 'github-readme';
        text = readme.readmeText;
      } else if (candidate.description.length >= normalized.minDescriptionChars) {
        state = 'ready';
        reader = 'github-description';
        text = candidate.description;
        fallbackReason = readme.failureReason ?? 'http_404';
      } else {
        state = 'needs_review';
        reader = 'none';
        text = normalizeText(readme.partialReadme || candidate.description || '');
        fallbackReason = readme.failureReason ?? 'http_404';
        reasonCode = ['http_404', 'empty_readme', 'thin_readme'].includes(fallbackReason)
          ? 'readme_missing_insufficient_description'
          : 'readme_unreadable_insufficient_description';
      }

      if (Buffer.byteLength(text, 'utf8') > pageLimit) {
        throw new Error('Normalized source exceeds byte limit');
      }
      if (state === 'ready' && video && selection?.capability?.githubTrendingEditorial
          && !trendingReadmeReady(reader, text)) {
        state = 'needs_review';
        reasonCode = 'readme_insufficient_for_trending_video';
      }

      const sourceHash = sha256(text);
      const textBytes = Buffer.byteLength(text, 'utf8');
      const excerpt = buildExcerpt(text || candidate.description);

      const citations = [
        {
          url: candidate.canonicalUrl,
          role: 'repo',
          ...(candidate.displayName ? { title: candidate.displayName } : {}),
          ...(excerpt ? { excerpt } : {}),
        },
      ];
      if (readme.readmeUrl) {
        citations.push({
          url: readme.readmeUrl,
          role: 'readme',
          ...(excerpt ? { excerpt } : {}),
        });
      }
      citations.push({
        url: windowEntry.finalUrl,
        role: 'trending-feed',
        window: spec.window,
      });

      const snapshot = {
        schemaVersion: 1,
        snapshotId: `snap-${randomUUID()}`,
        sourceKey: candidate.sourceKey,
        kind: 'url',
        collector: 'github-trending',
        ...(normalized.angle && { angle: normalized.angle }),
        state,
        sourceHash,
        sha256: sourceHash,
        textBytes,
        fetchedAt: itemFetchedAt,
        reader,
        provenance: {
          collector: 'github-trending',
          fetchedAt: itemFetchedAt,
          reader,
          originalUrl: candidate.canonicalUrl,
          finalUrl: readme.readmeUrl ?? candidate.canonicalUrl,
          repoUrl: candidate.canonicalUrl,
          readmeUrl: readme.readmeUrl ?? null,
          readmeHash: readme.readmeUrl ? sourceHash : null,
          repo: repoProvenance(candidate),
          window: spec.window,
          windowSince: spec.since,
          windowLanguage: spec.language,
          windowUrl: windowEntry.finalUrl,
          windowFetchedAt: windowEntry.fetchedAt,
          windowRank: candidate.rank,
          excerpt,
          citations,
          fallbackReason,
          reasonCode,
          attempts: readme.attempts,
        },
        text,
      };

      // Before the snapshot is written, so a repository that does not fit the angle leaves nothing behind.
      // So does one whose install commands are all too long for a code scene: no script of it could pass the checks.
      if (normalized.angle && !(contentProfile(snapshot).kinds.includes(normalized.angle) && hasShowableInstall(text))) {
        angleMismatchCount += 1;
        continue;
      }
      // Checked before it counts toward the limit, so the next repository takes the place of a thin one.
      check?.(snapshot);
      await writeVerifiedSnapshot(snapshotsDir, snapshot);
      items.push(formatSnapshotItem(snapshot));
      if (snapshot.state === 'ready') readyCount += 1;
    }
  }

  assertWindowRead('github-trending', windowsProvenance);

  const needsReviewCount = items.filter((item) => item.state === 'needs_review').length;
  const failedWindows = windowsProvenance.filter((entry) => entry.status === 'error').map((entry) => entry.window);
  let shortfall = null;
  if (readyCount < normalized.limit) {
    // A repository that only waits out its recent video, or has no commands to show, is not used up.
    const noAngleMatch = normalized.angle && !items.length && !(alreadyUsedCount > 0 && alreadyUsedCount === seen.size);
    const reason = noAngleMatch ? 'no_angle_match' : failedWindows.length > 0
      ? 'fallback_window_error'
      : (needsReviewCount > 0 ? 'insufficient_valid_items' : 'sources_exhausted');
    shortfall = {
      requested: normalized.limit,
      ready: readyCount,
      collected: items.length,
      needsReview: needsReviewCount,
      reason,
      ...(failedWindows.length > 0 ? { failedWindows } : {}),
    };
  }

  return {
    collector: 'github-trending',
    items,
    provenance: {
      collector: 'github-trending',
      fetchedAt: collectionFetchedAt,
      requestedLimit: normalized.limit,
      readyCount,
      collectedCount: items.length,
      needsReviewCount,
      ...(alreadyUsedCount > 0 && { alreadyUsedCount }),
      ...(recentlyUsedCount > 0 && { recentlyUsedCount }),
      ...(angleMismatchCount > 0 && { angleMismatchCount }),
      configuredWindows: normalized.windows.map((entry) => entry.window),
      windows: windowsProvenance,
      shortfall,
    },
    ...(selection ? { selection } : {}),
  };
}
