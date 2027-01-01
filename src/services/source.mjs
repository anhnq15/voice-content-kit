import { randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { mkdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { load } from 'cheerio';
import ipaddr from 'ipaddr.js';
import { ERROR_BODY_LIMIT, deadline, readCapped, readResponse, systemClock, untilAborted } from '../adapters/http.mjs';
import { tokenFor } from '../config/index.mjs';
import { CliError } from './cli-v1.mjs';
import { MIN_POINTS } from './content-duration.mjs';
import { contentProfile } from './content-profile.mjs';
import { contentSourceType, countContentUnits } from './content-units.mjs';
import { chromiumError, readInChromium } from './chromium-reader.mjs';
import { isWithin, json, readBounded, sha256 } from './files.mjs';
import { matchRssItem, parseFeedXml } from './rss.mjs';
import { runNewsCollector } from './collectors/news-collectors.mjs';
import { collectGitHubCompare } from './collectors/github-compare.mjs';
import { collectGitHubTrending } from './collectors/github-trending.mjs';

const INPUT_LIMIT = 240_000;
const PAGE_LIMIT = 2_000_000;
const URL_WINDOW_MS = 10_000;
const URL_WINDOW_REQUESTS = 20;
const MIN_READABLE_CHARS = 80;
const SNAPSHOT_ID_RE = /^[a-zA-Z0-9_.:-]{1,128}$/;
const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
  'fbclid', 'gclid', 'mc_cid', 'mc_eid',
]);
const JS_REQUIRED_RE = /(?:enable javascript|javascript (?:is required|to (?:continue|run)))/i;
const LOGIN_WALL_RE = /\b(sign in to continue|log in to continue|login required|please sign in|please log in|create an account to continue|members[- ]only|subscribe to read)\b|đăng nhập để tiếp tục|yêu cầu đăng nhập/i;

export class SourceSecurityError extends Error {
  constructor(message, code = 'unsafe_source') {
    super(message);
    this.name = 'SourceSecurityError';
    this.code = code;
    this.sourceSecurity = true;
  }
}

export const normalizeSourceText = (text) => String(text ?? '')
  .replace(/^\uFEFF/, '')
  .replace(/\r\n?/g, '\n')
  .normalize('NFC')
  .trim();

export function canonicalizeUrl(input) {
  const url = input instanceof URL ? new URL(input.href) : new URL(input);
  url.hash = '';
  url.hostname = url.hostname.toLowerCase();
  if ((url.protocol === 'http:' && url.port === '80') || (url.protocol === 'https:' && url.port === '443')) {
    url.port = '';
  }
  const entries = [...url.searchParams.entries()];
  const kept = entries.filter(([key]) => !TRACKING_PARAMS.has(key.toLowerCase()));
  if (kept.length !== entries.length) {
    url.search = '';
    for (const [key, value] of kept) url.searchParams.append(key, value);
  }
  return url.href;
}

export function isFirecrawlEnabled(config) {
  const profile = config?.source?.firecrawl;
  return Boolean(profile && profile.enabled !== false && profile.tokenEnv);
}

export async function publicAddress(input, lookupFn, signal) {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw new SourceSecurityError('Source URL must be a valid HTTP(S) URL');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new SourceSecurityError('Source URL must be HTTP(S) without credentials');
  }
  if ([...url.searchParams.keys()].some(key => /(?:token|secret|password|api[_-]?key|signature|credential|authorization)/i.test(key))) {
    throw new SourceSecurityError('Source URL must not include credentials');
  }
  url.hash = '';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local|internal)$/i.test(host)) {
    throw new SourceSecurityError('Source URL must use a public hostname');
  }
  signal.throwIfAborted();
  const literal = isIP(host);
  const addresses = literal
    ? [{ address: host, family: literal }]
    : await untilAborted(lookupFn(host, { all: true }), signal);
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast')) {
    throw new SourceSecurityError('Source URL must resolve only to public IP addresses');
  }
  return { url, address: addresses[0] };
}

function pinnedRequest(url, address, signal) {
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const req = request(url, {
      agent: false,
      autoSelectFamily: false,
      signal,
      lookup: (_host, options, callback) => {
        if (options.all) callback(null, [address]);
        else callback(null, address.address, address.family);
      },
      headers: {
        Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown,application/rss+xml,application/atom+xml,application/xml,application/json;q=0.9',
        'Accept-Encoding': 'identity',
        'User-Agent': 'voice-content-kit/0.1',
      },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

function createReadBudget(limit) {
  let remaining = limit;
  return {
    get exhausted() { return remaining === 0; },
    async read(body) {
      const chunks = [];
      let bytes = 0;
      if (!body) return Buffer.alloc(0);
      for await (const chunk of body) {
        bytes += chunk.byteLength;
        const withinSharedLimit = chunk.byteLength <= remaining;
        remaining = Math.max(0, remaining - chunk.byteLength);
        if (!withinSharedLimit) throw chromiumError('chromium_byte_limit');
        if (bytes > PAGE_LIMIT) throw chromiumError('chromium_byte_limit');
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, bytes);
    },
  };
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BROWSER_RESPONSE_HEADERS = [
  'content-type', 'content-security-policy', 'cross-origin-resource-policy',
  'cross-origin-embedder-policy', 'cross-origin-opener-policy',
  'access-control-allow-origin', 'access-control-allow-methods', 'access-control-allow-headers',
  'x-content-type-options',
];

function browserHeaders(headers) {
  return Object.fromEntries(BROWSER_RESPONSE_HEADERS
    .filter((name) => typeof headers[name] === 'string')
    .map((name) => [name, headers[name]]));
}

function createChromiumResourceLoader(page, { settings, lookupFn, request, budget, signal }) {
  let firstRequest = true;
  let requests = 0;
  let redirects = 0;
  return async (input, resourceType) => {
    signal.throwIfAborted();
    const initialDocument = firstRequest && resourceType === 'Document' && input.url === page.finalUrl;
    if (initialDocument) {
      firstRequest = false;
    } else if (++requests > (settings.maxSubresources ?? 60)) {
      throw chromiumError('chromium_request_limit');
    }
    if (input.method !== 'GET') throw chromiumError('chromium_resource_unsupported');
    const { url, address } = await publicAddress(input.url, lookupFn, signal);
    if (initialDocument) {
      return { url: url.href, status: page.status, headers: page.headers, body: page.rawBody };
    }
    const response = await request(url, address, signal);
    try {
      const status = response.statusCode;
      const headers = browserHeaders(response.headers);
      if (REDIRECTS.has(status) && response.headers.location) {
        if (++redirects > (settings.maxRedirects ?? 4)) throw chromiumError('chromium_redirect_limit');
        // Resolve again when Chromium requests the destination, so that each socket is pinned.
        await publicAddress(new URL(response.headers.location, url), lookupFn, signal);
        return { url: url.href, status, headers: { ...headers, location: response.headers.location }, body: Buffer.alloc(0) };
      }
      if (status < 200 || status >= 300) {
        if (resourceType === 'Document' && (status === 401 || status === 403)) {
          throw chromiumError('chromium_login_wall');
        }
        throw chromiumError(resourceType === 'Document' ? 'chromium_navigation_failed' : 'chromium_resource_unsupported');
      }
      const encoding = response.headers['content-encoding'];
      if (encoding && encoding !== 'identity') throw chromiumError('chromium_resource_unsupported');
      return { url: url.href, status, headers, body: await budget.read(response) };
    } finally {
      response.destroy();
    }
  };
}

async function readPage(input, { lookupFn, request, signal, budget, maxRedirects = 4, errorBody = false }) {
  let current = input;
  for (let redirects = 0; redirects <= maxRedirects; redirects++) {
    const { url, address } = await publicAddress(current, lookupFn, signal);
    const response = await request(url, address, signal);
    try {
      const status = response.statusCode;
      // With `errorBody`, a redirect over the limit is an answer like any other non-2xx one.
      if (REDIRECTS.has(status) && response.headers.location && !(errorBody && redirects === maxRedirects)) {
        current = new URL(response.headers.location, url).href;
        continue;
      }
      if (status < 200 || status >= 300) {
        if (errorBody) {
          return {
            finalUrl: url.href,
            type: (response.headers['content-type'] ?? '').split(';')[0].toLowerCase(),
            status,
            body: await readCapped(response, ERROR_BODY_LIMIT),
          };
        }
        const error = new Error(`Source HTTP ${status}`);
        error.statusCode = status;
        throw error;
      }
      if (Number(response.headers['content-length']) > PAGE_LIMIT) throw new Error('Source response exceeds byte limit');
      const encoding = response.headers['content-encoding'];
      if (encoding && encoding !== 'identity') throw new Error('Unsupported source content encoding');
      const rawBody = budget ? await budget.read(response) : null;
      return {
        finalUrl: url.href,
        type: (response.headers['content-type'] ?? '').split(';')[0].toLowerCase(),
        body: rawBody ? rawBody.toString('utf8') : await readResponse(response, PAGE_LIMIT),
        ...(rawBody && { rawBody, status, headers: browserHeaders(response.headers) }),
      };
    } finally {
      response.destroy();
    }
  }
  throw new Error('Source exceeds four redirects');
}

/**
 * `fetch`-shaped view of the public page reader, for callers that only need the body.
 * Per call, `errorBody: true` resolves a non-2xx answer with its status and capped body instead of rejecting.
 */
export function createPublicFetch({ lookupFn = lookup, request = pinnedRequest, timeoutMs = 15_000 } = {}) {
  return async (input, { signal, maxRedirects = 4, errorBody = false } = {}) => {
    const page = await readPage(input, {
      lookupFn, request, signal: deadline(signal, timeoutMs), maxRedirects, errorBody,
    });
    const status = page.status ?? 200;
    // 304 is the only non-2xx status that must not have a body.
    const response = new Response(status === 304 ? null : page.body, { status, headers: { 'content-type': page.type || 'text/plain' } });
    Object.defineProperty(response, 'url', { value: page.finalUrl });
    return response;
  };
}

function extractHtml(body) {
  const $ = load(body);
  const documents = $('script[type="application/ld+json"]').toArray().flatMap((element) => {
    try {
      return [JSON.parse($(element).text())];
    } catch {
      return [];
    }
  });
  let article;
  while (documents.length) {
    const value = documents.pop();
    if (Array.isArray(value)) {
      for (const item of value) documents.push(item);
    } else if (value && typeof value === 'object') {
      if ([value['@type']].flat().some((type) => typeof type === 'string' && /Article|BlogPosting/.test(type))) {
        article = value;
        break;
      }
      if (value['@graph']) documents.push(value['@graph']);
    }
  }
  const hasPasswordInput = $('input[type="password"]').length > 0;
  const alternateFeed = $('link[rel="alternate"][type*="rss"], link[rel="alternate"][type*="atom"]')
    .first()
    .attr('href') || null;
  $('script,style,noscript,nav,footer,aside,form,button,svg').remove();
  const title = [
    article?.headline,
    $('meta[property="og:title"]').first().attr('content'),
    $('title').first().text(),
    $('h1').first().text(),
  ].find((value) => typeof value === 'string' && value.trim()) ?? '';
  const articleRoot = $('article').first();
  const main = $('main,[role="main"]').first();
  const root = articleRoot.length ? articleRoot : main.length ? main : $('body');
  const text = [...new Set(root.find('h1,h2,h3,p,li,blockquote,pre').toArray()
    .map((element) => normalizeSourceText($(element).text())).filter(Boolean))].join('\n\n');
  const resolvedText = text.length >= 180 || typeof article?.articleBody !== 'string'
    ? text
    : normalizeSourceText(article.articleBody);
  const bodySnippet = normalizeSourceText($('body').text()).slice(0, 600);
  const isLoginWall = (hasPasswordInput && resolvedText.length < 400)
    || (LOGIN_WALL_RE.test(`${title} ${resolvedText} ${bodySnippet}`) && resolvedText.length < 400);
  return {
    title: normalizeSourceText(title),
    text: resolvedText,
    isLoginWall,
    alternateFeed,
  };
}

function mediumFeed(url) {
  if (!/(^|\.)medium\.com$/i.test(url.hostname)) return null;
  const segments = url.pathname.split('/');
  const author = segments.find((segment) => /^@[a-z0-9_.-]+$/i.test(segment));
  const postId = segments.at(-1)?.match(/-([a-f0-9]{12})$/i)?.[1];
  return author && postId ? { url: `https://medium.com/feed/${author}`, postId } : null;
}

function readable(article) {
  if (!article.title || article.text.length < MIN_READABLE_CHARS) {
    throw new Error('Page has insufficient readable article content');
  }
  return article;
}

async function directArticle(url, dependencies) {
  const feed = mediumFeed(url);
  if (feed) {
    try {
      const page = await readPage(feed.url, dependencies);
      if (!/xml|rss/.test(page.type)) throw new Error('Expected Medium RSS XML');
      const $ = load(page.body, { xmlMode: true });
      const item = $('item').filter((_, entry) => {
        const identity = $(entry).find('guid,link').text();
        return identity.includes(feed.postId);
      }).first();
      return readable({
        title: item.find('title').text().trim(),
        text: extractHtml(item.find('content\\:encoded').text()).text,
        finalUrl: url.href,
        reader: 'medium-rss',
      });
    } catch {
      dependencies.signal.throwIfAborted();
    }
  }
  const page = await readPage(url, dependencies);
  let article;
  if (page.type === 'text/plain') {
    const normalized = normalizeSourceText(page.body);
    article = { title: normalized.split('\n')[0].slice(0, 200), text: normalized };
  } else if (['text/html', 'application/xhtml+xml'].includes(page.type)) {
    article = extractHtml(page.body);
  } else {
    throw new Error(`Unsupported source content type: ${page.type || 'missing'}`);
  }
  return readable({ title: article.title, text: article.text, finalUrl: page.finalUrl, reader: 'direct' });
}

async function firecrawlArticle(url, { token, lookupFn, signal, fetchFn, budget }) {
  const response = await fetchFn('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ url: url.href, formats: ['markdown'], onlyMainContent: true, timeout: 30_000 }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Firecrawl HTTP ${response.status}`);
  }
  const body = budget
    ? (await budget.read(response.body)).toString('utf8') : await readResponse(response.body, PAGE_LIMIT);
  const { success, data } = JSON.parse(body);
  const metadata = data?.metadata;
  if (!success || typeof data?.markdown !== 'string' || typeof metadata?.title !== 'string'
      || typeof metadata.url !== 'string' || !Number.isInteger(metadata.statusCode)
      || metadata.statusCode < 200 || metadata.statusCode >= 300) throw new Error('Invalid Firecrawl response');
  const { url: final } = await publicAddress(metadata.url, lookupFn, signal);
  if (final.hostname !== url.hostname) throw new SourceSecurityError('Firecrawl redirected outside the publisher');
  return readable({
    title: normalizeSourceText(metadata.title),
    text: normalizeSourceText(data.markdown),
    finalUrl: final.href,
    reader: 'firecrawl',
  });
}

function classifyHttpError(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (Number.isInteger(error?.statusCode)) return `http_${error.statusCode}`;
  const msg = String(error?.message ?? '');
  if (error?.code === 'chromium_byte_limit' || /byte limit/i.test(msg)) return 'byte_limit';
  if (/four redirects/i.test(msg)) return 'redirect_limit';
  if (/Unsupported source content type/i.test(msg)) return 'unsupported_content_type';
  return 'http_error';
}

async function readLocalInputFile(config, fileValue, allowedExts, label) {
  const candidate = resolve(config.cwd, fileValue);
  if (!allowedExts.includes(extname(candidate).toLowerCase())) {
    throw new Error(`${label} must be ${allowedExts.join(' or ')}`);
  }
  const path = await realpath(candidate);
  const roots = await Promise.all(config.paths.inputDirs.map((root) => realpath(root).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  })));
  if (!roots.some((root) => root && isWithin(root, path))) {
    throw new SourceSecurityError(`${label} is outside configured inputDirs`);
  }
  const raw = await readBounded(path, INPUT_LIMIT);
  const content = new TextDecoder('utf-8', { fatal: true }).decode(raw);
  return { candidate, path, content };
}

async function writeVerifiedSnapshot(snapshotsDir, snapshot) {
  if (!SNAPSHOT_ID_RE.test(snapshot.snapshotId)) {
    throw new CliError('invalid_arguments', 'Invalid snapshot ID', { exitCode: 2, retryable: false });
  }
  if (typeof snapshot.text !== 'string') {
    throw new Error('Snapshot text must be a string');
  }
  const expectedHash = sha256(snapshot.text);
  if (snapshot.sha256 !== expectedHash || snapshot.sourceHash !== expectedHash) {
    throw new Error('Snapshot hash verification failed before write');
  }
  // Outside provenance, so it never enters a prompt. The caller formats this same object as its result item.
  snapshot.profile = contentProfile(snapshot);
  await mkdir(snapshotsDir, { recursive: true, mode: 0o700 });
  const finalPath = join(snapshotsDir, `${snapshot.snapshotId}.json`);
  const tempPath = join(snapshotsDir, `.${snapshot.snapshotId}.${randomUUID()}.tmp`);
  const payload = json(snapshot);
  try {
    await writeFile(tempPath, payload, { flag: 'wx', mode: 0o600 });
    // Read back from temp file and verify hash integrity before atomic publish.
    const verified = JSON.parse((await readBounded(tempPath, PAGE_LIMIT + 65_536)).toString('utf8'));
    if (
      !verified
      || verified.snapshotId !== snapshot.snapshotId
      || typeof verified.text !== 'string'
      || sha256(verified.text) !== verified.sourceHash
      || sha256(verified.text) !== verified.sha256
    ) {
      throw new Error('Snapshot verification failed before publish');
    }
    await rename(tempPath, finalPath);
  } finally {
    await unlink(tempPath).catch((error) => {
      if (error.code !== 'ENOENT') throw error;
    });
  }
  return snapshot;
}

async function loadSnapshot(snapshotsDir, snapshotId, { allowNeedsReview = false } = {}) {
  if (!SNAPSHOT_ID_RE.test(snapshotId)) {
    throw new CliError('invalid_arguments', 'Invalid snapshot ID', { exitCode: 2, retryable: false });
  }
  const snapshotPath = join(snapshotsDir, `${snapshotId}.json`);
  let snapshot;
  try {
    snapshot = JSON.parse((await readBounded(snapshotPath, PAGE_LIMIT + 65_536)).toString('utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new CliError('snapshot_not_found', `Snapshot ${snapshotId} not found`, { exitCode: 3, retryable: false });
    }
    if (error instanceof SyntaxError) {
      throw new CliError('snapshot_corrupt', `Snapshot ${snapshotId} is unreadable or corrupt`, { exitCode: 3, retryable: false });
    }
    throw error;
  }
  if (
    !snapshot
    || typeof snapshot.text !== 'string'
    || sha256(snapshot.text) !== snapshot.sha256
    || (snapshot.sourceHash !== undefined && sha256(snapshot.text) !== snapshot.sourceHash)
  ) {
    throw new CliError('snapshot_corrupt', `Snapshot ${snapshotId} hash mismatch`, { exitCode: 3, retryable: false });
  }
  if (!allowNeedsReview && snapshot.state === 'needs_review') {
    const reasonCode = snapshot.provenance?.reasonCode ?? 'needs_review';
    throw new CliError(
      'snapshot_needs_review',
      `Snapshot ${snapshotId} requires review (${reasonCode}) and cannot be dispatched`,
      {
        exitCode: 3,
        retryable: false,
        details: {
          snapshotId,
          state: 'needs_review',
          reasonCode,
          fallbackReason: snapshot.provenance?.fallbackReason ?? null,
        },
      },
    );
  }
  return snapshot;
}

export function formatSnapshotItem(snapshot) {
  return {
    snapshotId: snapshot.snapshotId,
    sourceKey: snapshot.sourceKey,
    kind: snapshot.kind,
    ...(snapshot.collector ? { collector: snapshot.collector } : {}),
    sourceHash: snapshot.sourceHash ?? snapshot.sha256,
    textBytes: snapshot.textBytes ?? Buffer.byteLength(snapshot.text ?? '', 'utf8'),
    state: snapshot.state ?? 'ready',
    ...(snapshot.contentUnits !== undefined && { contentUnits: snapshot.contentUnits }),
    ...(snapshot.profile !== undefined && { profile: snapshot.profile }),
    fetchedAt: snapshot.fetchedAt ?? snapshot.provenance?.fetchedAt,
    reader: snapshot.reader ?? snapshot.provenance?.reader ?? snapshot.kind,
    provenance: snapshot.provenance,
  };
}

/**
 * `collect --duration-policy content`: note how many facts the full text holds, and hold back a source with
 * too few for a video. An earlier reason for review stays.
 */
function applyContentUnits(snapshot) {
  snapshot.contentUnits = countContentUnits({ sourceType: contentSourceType(snapshot), text: snapshot.text });
  if (snapshot.state === 'ready' && snapshot.contentUnits !== null && snapshot.contentUnits < MIN_POINTS) {
    snapshot.state = 'needs_review';
    snapshot.provenance.reasonCode = 'insufficient_content';
  }
  return snapshot;
}

function formatRssText(item) {
  const snippet = normalizeSourceText(item?.snippet ?? '');
  const title = normalizeSourceText(item?.title ?? '');
  if (!snippet) return '';
  if (title && !snippet.startsWith(title)) return `${title}\n\n${snippet}`;
  return snippet;
}

function buildExcerpt(text) {
  const clean = normalizeSourceText(text);
  if (!clean) return '';
  return clean.length > 280 ? `${clean.slice(0, 277)}...` : clean;
}

export function createSourceService(config, dependencies = {}) {
  const {
    lookupFn = lookup, request = pinnedRequest, fetchFn = fetch, timeoutMs = 15_000, runBrowser, isReserved, recentRuns,
    clock = systemClock,
  } = dependencies;
  const snapshotsDir = join(dirname(config.paths.runsDir), 'snapshots');
  let active = 0;
  const recent = [];
  let released = Promise.withResolvers();

  const windowDelay = () => {
    const now = clock.now();
    while (recent.length && recent[0] <= now - URL_WINDOW_MS) recent.shift();
    return recent.length >= URL_WINDOW_REQUESTS ? recent[0] + URL_WINDOW_MS - now : 0;
  };

  /**
   * A collector sets `wait` and sleeps until a place is free; only `signal` can end the wait. Any other
   * caller gets an error when the budget is used up.
   */
  async function withUrlBudget(fn, { wait = false, signal } = {}) {
    for (let delay = windowDelay(); wait && (active >= 4 || delay > 0); delay = windowDelay()) {
      signal?.throwIfAborted();
      if (active >= 4) await (signal ? untilAborted(released.promise, signal) : released.promise);
      else await clock.sleep(Math.ceil(delay), signal);
    }
    signal?.throwIfAborted();
    if (active >= 4) throw new Error('Source reader has four active requests');
    if (windowDelay() > 0) throw new Error('Source reader exceeded 20 URL requests per 10 seconds');
    recent.push(clock.now());
    active++;
    try {
      return await fn();
    } finally {
      active--;
      released.resolve();
      released = Promise.withResolvers();
    }
  }

  async function collectUrlItem({ url: rawUrl, rssItem = null, rssFeed = null, signal, persist = true, check, inBudget = withUrlBudget } = {}) {
    signal?.throwIfAborted();
    const fetchedAt = new Date().toISOString();
    const chromium = config.source?.chromium;
    const sharedSignal = chromium?.enabled ? clock.deadline(signal, timeoutMs) : null;
    const budget = sharedSignal ? createReadBudget(chromium.maxBytes ?? PAGE_LIMIT) : undefined;
    const readSignal = () => sharedSignal ?? clock.deadline(signal, timeoutMs);
    const { url } = await publicAddress(rawUrl, lookupFn, readSignal());
    const originalUrl = canonicalizeUrl(url);
    const attempts = [];
    let finalUrl = null;
    let article = null;
    let reader = 'none';
    let fallbackReason = null;
    let httpFailureReason = null;
    let partialText = '';
    let discoveredFeedUrl = null;
    let scriptPage = null;

    await inBudget(async () => {
      // 1. Legacy Firecrawl priority if explicitly enabled in config.
      if (isFirecrawlEnabled(config)) {
        const token = tokenFor(config.source.firecrawl, config.env);
        try {
          const fc = await firecrawlArticle(url, { token, lookupFn, fetchFn, budget, signal: sharedSignal ?? clock.deadline(signal, 33_000) });
          attempts.push({ reader: 'firecrawl', ok: true });
          article = fc;
          reader = 'firecrawl';
          finalUrl = canonicalizeUrl(fc.finalUrl);
        } catch (error) {
          if (error instanceof SourceSecurityError) throw error;
          signal?.throwIfAborted();
          attempts.push({ reader: 'firecrawl', ok: false, reason: 'firecrawl_failed' });
          fallbackReason = 'firecrawl_failed';
        }
      }

      // 2. Direct HTTP reader (if Firecrawl did not run or failed).
      if (!article) {
        try {
          const page = await readPage(url, { lookupFn, request, signal: readSignal(), budget });
          finalUrl = canonicalizeUrl(page.finalUrl);
          if (page.type === 'text/plain') {
            const normalized = normalizeSourceText(page.body);
            if (!normalized) {
              httpFailureReason = 'empty_html';
            } else if (normalized.length < MIN_READABLE_CHARS) {
              partialText = normalized;
              httpFailureReason = 'thin_html';
            } else {
              article = {
                title: normalized.split('\n')[0].slice(0, 200),
                text: normalized,
                finalUrl,
              };
              reader = 'http';
            }
          } else if (['text/html', 'application/xhtml+xml'].includes(page.type)) {
            if (!page.body || !page.body.trim()) {
              httpFailureReason = 'empty_html';
            } else {
              const extracted = extractHtml(page.body);
              if (extracted.alternateFeed) {
                try {
                  discoveredFeedUrl = new URL(extracted.alternateFeed, page.finalUrl).href;
                } catch {
                  discoveredFeedUrl = null;
                }
              }
              if (sharedSignal && !extracted.isLoginWall
                  && (!extracted.title || extracted.text.length < MIN_READABLE_CHARS || (extracted.text.length < 400 && JS_REQUIRED_RE.test(extracted.text)))
                  && (JS_REQUIRED_RE.test(page.body) || /<script\b[^>]*\bsrc\s*=|<script\b[^>]*>\s*[^\s<]/i.test(page.body))) {
                scriptPage = page;
              }
              if (extracted.isLoginWall) {
                partialText = extracted.text;
                httpFailureReason = 'login_wall';
              } else if (!extracted.text) {
                httpFailureReason = 'empty_html';
              } else if (scriptPage || !extracted.title || extracted.text.length < MIN_READABLE_CHARS) {
                partialText = extracted.text;
                httpFailureReason = 'thin_html';
              } else {
                article = { title: extracted.title, text: extracted.text, finalUrl };
                reader = 'http';
              }
            }
          } else {
            httpFailureReason = 'unsupported_content_type';
          }
          if (article) {
            attempts.push({ reader: 'http', ok: true });
          } else {
            attempts.push({ reader: 'http', ok: false, reason: httpFailureReason });
          }
        } catch (error) {
          if (error instanceof SourceSecurityError) throw error;
          signal?.throwIfAborted();
          httpFailureReason = classifyHttpError(error);
          attempts.push({ reader: 'http', ok: false, reason: httpFailureReason });
        }
      }
      if (!article && scriptPage) {
        try {
          const rendered = await readInChromium(config, scriptPage.finalUrl, {
            signal: sharedSignal,
            runBrowser,
            createLoader: (scopedSignal) => createChromiumResourceLoader(scriptPage, {
              settings: chromium, lookupFn, request, budget, signal: scopedSignal,
            }),
          });
          sharedSignal.throwIfAborted();
          const extracted = extractHtml(rendered.body);
          if (extracted.isLoginWall) throw chromiumError('chromium_login_wall');
          if (!extracted.title || extracted.text.length < MIN_READABLE_CHARS || JS_REQUIRED_RE.test(extracted.text)) {
            throw chromiumError('chromium_insufficient_content');
          }
          finalUrl = canonicalizeUrl(rendered.finalUrl);
          article = { title: extracted.title, text: extracted.text, finalUrl };
          reader = 'chromium';
          attempts.push({ reader, ok: true });
        } catch (error) {
          signal?.throwIfAborted();
          const code = error instanceof SourceSecurityError ? 'chromium_egress_blocked' : error?.code;
          httpFailureReason = typeof code === 'string' && code.startsWith('chromium_')
            ? code
            : code === 'lock_busy' ? 'chromium_lock_busy'
              : (error?.name === 'TimeoutError' || error?.name === 'AbortError') ? 'chromium_timeout' : 'chromium_failed';
          attempts.push({ reader: 'chromium', ok: false, reason: httpFailureReason });
        }
      }
    });

    // 3. RSS snippet fallback when the web readers could not read the article.
    let matchedRss = rssItem;
    if (!article) {
      if (!matchedRss && rssFeed) {
        try {
          const parsed = typeof rssFeed === 'string' ? parseFeedXml(rssFeed) : rssFeed;
          matchedRss = matchRssItem(parsed.items, finalUrl ?? originalUrl, canonicalizeUrl);
        } catch {
          matchedRss = null;
        }
      }
      if (!matchedRss) {
        const medium = mediumFeed(url);
        const feedUrlToTry = medium?.url ?? discoveredFeedUrl;
        if (feedUrlToTry && !sharedSignal?.aborted && !budget?.exhausted) {
          try {
            const feedPage = await readPage(feedUrlToTry, { lookupFn, request, signal: readSignal(), budget });
            const parsed = parseFeedXml(feedPage.body);
            const found = matchRssItem(parsed.items, finalUrl ?? originalUrl, canonicalizeUrl)
              ?? (medium ? parsed.items.find((entry) => `${entry.guid} ${entry.link}`.includes(medium.postId)) : null);
            if (found) {
              matchedRss = { ...found, feedUrl: canonicalizeUrl(feedPage.finalUrl) };
            }
          } catch (error) {
            if (error instanceof SourceSecurityError) throw error;
            signal?.throwIfAborted();
          }
        }
      }

      if (matchedRss) {
        const rssText = formatRssText(matchedRss);
        if (rssText.length >= MIN_READABLE_CHARS) {
          article = {
            title: normalizeSourceText(matchedRss.title || ''),
            text: rssText,
            finalUrl: finalUrl ?? originalUrl,
          };
          reader = 'rss';
          fallbackReason = httpFailureReason ?? fallbackReason;
          attempts.push({ reader: 'rss', ok: true });
        } else {
          partialText = rssText || partialText;
          attempts.push({
            reader: 'rss',
            ok: false,
            reason: rssText ? 'insufficient_rss_snippet' : 'missing_rss_snippet',
          });
        }
      }
    }

    const state = article ? 'ready' : 'needs_review';
    const text = normalizeSourceText(article ? article.text : partialText);
    if (Buffer.byteLength(text, 'utf8') > PAGE_LIMIT) {
      throw new Error('Normalized source exceeds byte limit');
    }
    const sourceHash = sha256(text);
    const textBytes = Buffer.byteLength(text, 'utf8');
    const canonicalUrl = finalUrl ?? originalUrl;
    const reasonCode = state === 'ready'
      ? null
      : (matchedRss
        ? (formatRssText(matchedRss) ? 'insufficient_rss_snippet' : 'missing_rss_snippet')
        : (httpFailureReason ?? 'insufficient_content'));
    const effectiveFallbackReason = state === 'ready'
      ? fallbackReason
      : (httpFailureReason ?? fallbackReason);

    const citations = [];
    if (canonicalUrl) {
      citations.push({
        url: canonicalUrl,
        ...(article?.title || matchedRss?.title ? { title: article?.title || matchedRss?.title } : {}),
        ...(text ? { excerpt: buildExcerpt(text) } : {}),
      });
    }
    if (matchedRss?.feedUrl) {
      citations.push({ url: matchedRss.feedUrl, role: 'feed' });
    }

    const snapshot = {
      schemaVersion: 1,
      snapshotId: `snap-${randomUUID()}`,
      sourceKey: canonicalUrl,
      kind: 'url',
      state,
      sourceHash,
      sha256: sourceHash,
      textBytes,
      fetchedAt,
      reader,
      provenance: {
        fetchedAt,
        reader,
        ...(article?.title || matchedRss?.title ? { title: article?.title || matchedRss?.title } : {}),
        originalUrl,
        finalUrl,
        ...(matchedRss?.feedUrl ? { feedUrl: matchedRss.feedUrl } : {}),
        ...(matchedRss?.feedFile ? { feedFile: matchedRss.feedFile } : {}),
        citations,
        fallbackReason: effectiveFallbackReason,
        reasonCode,
        attempts,
      },
      text,
    };

    signal?.throwIfAborted();
    if (!persist) return snapshot;
    check?.(snapshot);
    await writeVerifiedSnapshot(snapshotsDir, snapshot);
    return formatSnapshotItem(snapshot);
  }

  async function collectRssFeedItems(parsed, { feedUrl = null, feedFile = null, signal, check } = {}) {
    const items = [];
    for (const entry of parsed.items) {
      signal?.throwIfAborted();
      if (entry.link) {
        const collected = await collectUrlItem({
          url: entry.link,
          rssItem: { ...entry, ...(feedUrl ? { feedUrl } : {}), ...(feedFile ? { feedFile } : {}) },
          signal,
          check,
        });
        items.push(collected);
      } else {
        const fetchedAt = new Date().toISOString();
        const text = formatRssText(entry);
        const state = text.length >= MIN_READABLE_CHARS ? 'ready' : 'needs_review';
        const sourceHash = sha256(text);
        const textBytes = Buffer.byteLength(text, 'utf8');
        const reasonCode = state === 'ready' ? null : (text ? 'insufficient_rss_snippet' : 'missing_rss_snippet');
        const snapshot = {
          schemaVersion: 1,
          snapshotId: `snap-${randomUUID()}`,
          sourceKey: entry.guid || sourceHash,
          kind: 'text',
          state,
          sourceHash,
          sha256: sourceHash,
          textBytes,
          fetchedAt,
          reader: state === 'ready' ? 'rss' : 'none',
          provenance: {
            fetchedAt,
            reader: state === 'ready' ? 'rss' : 'none',
            ...(entry.title ? { title: entry.title } : {}),
            originalUrl: null,
            finalUrl: null,
            ...(feedUrl ? { feedUrl } : {}),
            ...(feedFile ? { feedFile } : {}),
            citations: feedUrl ? [{ url: feedUrl, role: 'feed', ...(text ? { excerpt: buildExcerpt(text) } : {}) }] : [],
            fallbackReason: null,
            reasonCode,
          },
          text,
        };
        check?.(snapshot);
        await writeVerifiedSnapshot(snapshotsDir, snapshot);
        items.push(formatSnapshotItem(snapshot));
      }
    }
    return { items };
  }

  // Read only direct HTTP content. Never launch Chromium, AI or third-party readers during preview.
  async function previewSource(input, { signal, select = false, check } = {}) {
    const { kind, value, limit = 10, research, sourceRef, itemId, expectedDigest } = input;
    const invalid = () => { throw new CliError('invalid_arguments', 'Invalid source preview request', { exitCode: 2 }); };
    if (!select && research && !kind && !sourceRef) {
      if (typeof research.topic !== 'string' || !research.topic.trim() || research.topic.length > 300
          || typeof research.category !== 'string' || research.category.length > 80) invalid();
      return { selectionMode: 'research', items: [], warnings: [], research: { topic: research.topic, category: research.category } };
    }
    if (!select && sourceRef && !kind && !research) {
      if (typeof sourceRef !== 'string' || !/^[a-zA-Z0-9_.-]{1,100}$/.test(sourceRef)) invalid();
      return { selectionMode: 'collector', items: [], warnings: ['resolved_at_collect'], sourceRef };
    }
    if (sourceRef || research || !['url', 'rss-url'].includes(kind) || typeof value !== 'string'
        || !Number.isInteger(limit) || limit < 1 || limit > 10) invalid();
    const timeout = deadline(signal, 10000);
    const budget = createReadBudget(PAGE_LIMIT);
    const pageFor = url => withUrlBudget(() => readPage(url, { lookupFn, request, signal: timeout, budget, maxRedirects: 3 }));
    try {
      const page = await pageFor(value);
      const feed = kind === 'rss-url';
      if (feed && /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(page.body)) throw new SourceSecurityError('Invalid XML declaration');
      const entries = feed ? parseFeedXml(page.body).items.slice(0, limit) : [{ link: value }];
      const items = [];
      const warnings = [];
      for (const entry of entries) {
        const id = sha256(json([value, entry.guid || entry.link || entry.title]));
        if (select && id !== itemId) continue;
        let article = feed ? null : page;
        if (feed && entry.link) {
          try {
            article = await pageFor(entry.link);
          } catch (error) {
            if (select || error instanceof SourceSecurityError) throw error;
            warnings.push('article_unavailable');
            if (timeout.aborted || budget.exhausted) break;
            continue;
          }
        }
        const parsed = !article ? { title: entry.title, text: formatRssText(entry) }
          : article.type === 'text/plain' ? { text: normalizeSourceText(article.body) } : extractHtml(article.body);
        const text = parsed.isLoginWall ? '' : parsed.text || formatRssText(entry);
        const title = (parsed.title || entry.title || text.split('\n')[0]).slice(0, 200);
        const digest = sha256(json([id, entry, title, text, article?.finalUrl]));
        const ready = text.length >= MIN_READABLE_CHARS;
        if (!select) {
          items.push({ itemId: id, digest, title, excerpt: buildExcerpt(text), publishedAt: entry.publishedAt ?? null, ready });
          continue;
        }
        if (digest !== expectedDigest) continue;
        if (!ready) throw new CliError('source_unavailable', 'Selected source is not readable');
        const fetchedAt = new Date().toISOString();
        const sourceHash = sha256(text);
        const reader = article ? 'http' : 'rss';
        const finalUrl = article ? canonicalizeUrl(article.finalUrl) : null;
        const snapshot = {
          schemaVersion: 1, snapshotId: 'snap-' + randomUUID(), sourceKey: finalUrl || entry.guid || id,
          kind: article ? 'url' : 'text', state: 'ready', sourceHash, sha256: sourceHash, text,
          textBytes: Buffer.byteLength(text), fetchedAt, reader,
          provenance: { title, fetchedAt, reader, originalUrl: entry.link || null, finalUrl,
            ...(feed && { feedUrl: page.finalUrl }), fallbackReason: null, reasonCode: null,
            citations: [{ url: finalUrl || page.finalUrl, role: article ? 'article' : 'feed', excerpt: buildExcerpt(text) }] },
        };
        check?.(snapshot);
        await writeVerifiedSnapshot(snapshotsDir, snapshot);
        return { items: [formatSnapshotItem(snapshot)] };
      }
      if (select) throw new CliError('source_changed', 'Preview the source again before collecting');
      if (items.some(i => !i.ready)) warnings.push('needs_review');
      return { selectionMode: 'item', items, warnings: [...new Set(warnings)] };
    } catch (error) {
      if (error instanceof CliError) throw error;
      if (error instanceof SourceSecurityError) throw new CliError('source_blocked', 'Source URL is not permitted');
      throw new CliError('source_unavailable', 'Unable to read the selected source');
    }
  }

  async function collect(input, { signal, onEvent, durationPolicy } = {}) {
    signal?.throwIfAborted();
    const check = durationPolicy === 'content' ? applyContentUnits : undefined;
    onEvent?.('collect.started');
    if (input.itemId !== undefined || input.expectedDigest !== undefined) {
      const result = await previewSource(input, { signal, select: true, check });
      onEvent?.('collect.completed');
      return result;
    }
    let result;

    if (input.kind === 'file') {
      const fetchedAt = new Date().toISOString();
      const { candidate, content } = await readLocalInputFile(config, input.value, ['.txt', '.md'], 'Source file');
      const text = normalizeSourceText(content);
      if (Buffer.byteLength(text, 'utf8') > PAGE_LIMIT) {
        throw new Error('Normalized source exceeds byte limit');
      }
      const state = text.length > 0 ? 'ready' : 'needs_review';
      const sourceHash = sha256(text);
      const textBytes = Buffer.byteLength(text, 'utf8');
      const snapshot = {
        schemaVersion: 1,
        snapshotId: `snap-${randomUUID()}`,
        sourceKey: sourceHash,
        kind: 'file',
        state,
        sourceHash,
        sha256: sourceHash,
        textBytes,
        fetchedAt,
        reader: 'file',
        provenance: {
          fetchedAt,
          reader: 'file',
          name: basename(candidate),
          originalUrl: null,
          finalUrl: null,
          citations: [],
          fallbackReason: null,
          reasonCode: state === 'ready' ? null : 'empty_file',
        },
        text,
      };
      check?.(snapshot);
      await writeVerifiedSnapshot(snapshotsDir, snapshot);
      result = { items: [formatSnapshotItem(snapshot)] };
    } else if (input.kind === 'url') {
      const item = await collectUrlItem({
        url: input.value,
        rssItem: input.rssItem ?? null,
        rssFeed: input.rssFeed ?? null,
        signal,
        check,
      });
      result = { items: [item] };
    } else if (input.kind === 'rss-url') {
      const page = await withUrlBudget(() => readPage(input.value, {
        lookupFn,
        request,
        signal: deadline(signal, timeoutMs),
      }));
      const parsed = parseFeedXml(page.body);
      result = await collectRssFeedItems(parsed, {
        feedUrl: canonicalizeUrl(page.finalUrl),
        signal,
        check,
      });
    } else if (input.kind === 'rss-file') {
      const { candidate, content } = await readLocalInputFile(config, input.value, ['.xml', '.rss', '.atom'], 'RSS file');
      const parsed = parseFeedXml(content);
      result = await collectRssFeedItems(parsed, {
        feedFile: basename(candidate),
        signal,
        check,
      });
    } else if (input.kind === 'collector') {
      result = await runNewsCollector(input, {
        config,
        snapshotsDir,
        isReserved,
        recentRuns,
        signal,
        clock,
        check,
        // `onStart` tells when the wait is over and the request starts.
        fetchPage: (url, opts = {}) => withUrlBudget(() => {
          opts.onStart?.();
          return readPage(url, {
            lookupFn,
            request,
            signal: clock.deadline(opts.signal ?? signal, opts.timeoutMs ?? timeoutMs),
          });
        }, { wait: true, signal: opts.signal ?? signal }),
        readArticle: async (url, opts = {}) => {
          // The article takes its place first, so the wait does not use up its reading time.
          const snap = await withUrlBudget(() => collectUrlItem({
            url,
            rssItem: opts.rssItem ?? null,
            rssFeed: opts.rssFeed ?? null,
            signal: opts.signal ?? signal,
            persist: false,
            inBudget: (read) => read(),
          }), { wait: true, signal: opts.signal ?? signal });
          return {
            text: snap.text,
            title: snap.provenance?.title ?? '',
            finalUrl: snap.provenance?.finalUrl ?? snap.provenance?.originalUrl ?? url,
            reader: snap.reader,
            fallbackReason: snap.provenance?.fallbackReason ?? null,
            reasonCode: snap.provenance?.reasonCode ?? null,
            attempts: snap.provenance?.attempts ?? [],
            state: snap.state,
          };
        },
        readLocalFile: (fileValue, allowedExts, label) => readLocalInputFile(config, fileValue, allowedExts, label),
        // The collectors write a finished item before they list it, so both show the checked state.
        writeSnapshot: (snapshot) => writeVerifiedSnapshot(snapshotsDir, check ? check(snapshot) : snapshot),
        formatSnapshotItem,
        classifyHttpError,
      });
    } else if (input.kind === 'github-trending' || input.kind === 'github-compare') {
      const collectFromGitHub = input.kind === 'github-compare' ? collectGitHubCompare : collectGitHubTrending;
      result = await collectFromGitHub(input, {
        config,
        snapshotsDir,
        isReserved,
        recentRuns,
        now: clock.wall,
        readPageSafe: (targetUrl, reqSignal) => withUrlBudget(() => readPage(targetUrl, {
          lookupFn,
          request,
          signal: clock.deadline(reqSignal, timeoutMs),
        }), { wait: true, signal: reqSignal }),
        extractHtml,
        classifyHttpError,
        canonicalizeUrl,
        writeVerifiedSnapshot,
        formatSnapshotItem,
        buildExcerpt,
        pageLimit: PAGE_LIMIT,
        minReadableChars: MIN_READABLE_CHARS,
        check,
        signal,
        onEvent,
      });
    } else {
      throw new CliError('invalid_arguments', `Unsupported collect source kind: ${input.kind}`, {
        exitCode: 2,
        retryable: false,
      });
    }

    onEvent?.('collect.completed');
    return result;
  }

  async function resolveSource(source, { signal } = {}) {
    signal?.throwIfAborted();
    const provenance = { fetchedAt: new Date().toISOString() };
    let text = source.value;
    if (source.kind === 'snapshot') {
      return loadSnapshot(snapshotsDir, source.value, { allowNeedsReview: false });
    }
    if (source.kind === 'file') {
      const { candidate, content } = await readLocalInputFile(config, source.value, ['.txt', '.md'], 'Source file');
      text = content;
      provenance.name = basename(candidate);
    }
    if (source.kind === 'url') {
      await withUrlBudget(async () => {
        const { url } = await publicAddress(source.value, lookupFn, deadline(signal, timeoutMs));
        let article;
        if (isFirecrawlEnabled(config)) {
          const token = tokenFor(config.source.firecrawl, config.env);
          try {
            article = await firecrawlArticle(url, { token, lookupFn, fetchFn, signal: deadline(signal, 33_000) });
          } catch (error) {
            if (error instanceof SourceSecurityError) throw error;
            signal?.throwIfAborted();
          }
        }
        article ??= await directArticle(url, { lookupFn, request, signal: deadline(signal, timeoutMs) });
        const { text: body, ...details } = article;
        Object.assign(provenance, { url: url.href, ...details });
        text = body;
      });
    }
    text = normalizeSourceText(text);
    if (!text) throw new Error('Source is empty');
    if (Buffer.byteLength(text) > PAGE_LIMIT) throw new Error('Normalized source exceeds byte limit');
    const sourceHash = sha256(text);
    const sourceKey = source.kind === 'url'
      ? canonicalizeUrl(provenance.finalUrl ?? provenance.url)
      : sourceHash;
    return { kind: source.kind, sourceKey, sourceHash, provenance, text, sha256: sourceHash };
  }

  resolveSource.preview = previewSource;
  resolveSource.collect = collect;
  resolveSource.getSnapshot = (snapshotId, options) => loadSnapshot(snapshotsDir, snapshotId, { allowNeedsReview: true, ...options });
  resolveSource.formatSnapshotItem = formatSnapshotItem;
  resolveSource.snapshotsDir = snapshotsDir;
  return resolveSource;
}
