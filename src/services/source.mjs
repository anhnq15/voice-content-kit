import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import { realpath } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { load } from 'cheerio';
import ipaddr from 'ipaddr.js';
import { deadline, readResponse, untilAborted } from '../adapters/http.mjs';
import { tokenFor } from '../config/index.mjs';
import { CliError } from './cli-v1.mjs';
import { isWithin, readBounded, sha256 } from './files.mjs';

const INPUT_LIMIT = 240_000;
const PAGE_LIMIT = 2_000_000;
const URL_WINDOW_MS = 10_000;
const URL_WINDOW_REQUESTS = 20;
const normalize = (text) => text.replace(/\r\n?/g, '\n').normalize('NFC').trim();

export async function publicAddress(input, lookupFn, signal) {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Source URL must be HTTP(S) without credentials');
  }
  url.hash = '';
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (host === 'localhost' || /\.(localhost|local|internal)$/i.test(host)) {
    throw new Error('Source URL must use a public hostname');
  }
  signal.throwIfAborted();
  const literal = isIP(host);
  const addresses = literal
    ? [{ address: host, family: literal }]
    : await untilAborted(lookupFn(host, { all: true }), signal);
  if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast')) {
    throw new Error('Source URL must resolve only to public IP addresses');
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
        Accept: 'text/html,application/xhtml+xml,text/plain,application/rss+xml,application/xml',
        'Accept-Encoding': 'identity',
        'User-Agent': 'voice-content-kit/0.1',
      },
    }, resolve);
    req.on('error', reject);
    req.end();
  });
}

async function readPage(input, { lookupFn, request, signal }) {
  let current = input;
  for (let redirects = 0; redirects <= 4; redirects++) {
    const { url, address } = await publicAddress(current, lookupFn, signal);
    const response = await request(url, address, signal);
    try {
      const status = response.statusCode;
      if ([301, 302, 303, 307, 308].includes(status) && response.headers.location) {
        current = new URL(response.headers.location, url).href;
        continue;
      }
      if (status < 200 || status >= 300) throw new Error(`Source HTTP ${status}`);
      if (Number(response.headers['content-length']) > PAGE_LIMIT) throw new Error('Source response exceeds byte limit');
      const encoding = response.headers['content-encoding'];
      if (encoding && encoding !== 'identity') throw new Error('Unsupported source content encoding');
      return {
        finalUrl: url.href,
        type: (response.headers['content-type'] ?? '').split(';')[0].toLowerCase(),
        body: await readResponse(response, PAGE_LIMIT),
      };
    } finally {
      response.destroy();
    }
  }
  throw new Error('Source exceeds four redirects');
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
    .map((element) => normalize($(element).text())).filter(Boolean))].join('\n\n');
  return {
    title: normalize(title),
    text: text.length >= 180 || typeof article?.articleBody !== 'string' ? text : normalize(article.articleBody),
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
  if (!article.title || article.text.length < 80) throw new Error('Page has insufficient readable article content');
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
    article = { title: normalize(page.body).split('\n')[0].slice(0, 200), text: normalize(page.body) };
  } else if (['text/html', 'application/xhtml+xml'].includes(page.type)) {
    article = extractHtml(page.body);
  } else {
    throw new Error(`Unsupported source content type: ${page.type || 'missing'}`);
  }
  return readable({ ...article, finalUrl: page.finalUrl, reader: 'direct' });
}

async function firecrawlArticle(url, { token, lookupFn, signal, fetchFn }) {
  const response = await fetchFn('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST', redirect: 'error', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ url: url.href, formats: ['markdown'], onlyMainContent: true, timeout: 30_000 }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Firecrawl HTTP ${response.status}`);
  }
  const { success, data } = JSON.parse(await readResponse(response.body, PAGE_LIMIT));
  const metadata = data?.metadata;
  if (!success || typeof data?.markdown !== 'string' || typeof metadata?.title !== 'string'
      || typeof metadata.url !== 'string' || !Number.isInteger(metadata.statusCode)
      || metadata.statusCode < 200 || metadata.statusCode >= 300) throw new Error('Invalid Firecrawl response');
  const { url: final } = await publicAddress(metadata.url, lookupFn, signal);
  if (final.hostname !== url.hostname) throw new Error('Firecrawl redirected outside the publisher');
  return readable({ title: normalize(metadata.title), text: normalize(data.markdown), finalUrl: final.href, reader: 'firecrawl' });
}

export function createSourceService(config, dependencies = {}) {
  const {
    lookupFn = lookup, request = pinnedRequest, fetchFn = fetch, timeoutMs = 15_000,
  } = dependencies;
  let active = 0;
  const recent = [];
  return async function resolveSource(source, { signal } = {}) {
    signal?.throwIfAborted();
    const provenance = { fetchedAt: new Date().toISOString() };
    let text = source.value;
    if (source.kind === 'snapshot') {
      if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(source.value)) {
        throw new CliError('invalid_arguments', 'Invalid snapshot ID', { exitCode: 2, retryable: false });
      }
      const snapshotPath = join(dirname(config.paths.runsDir), 'snapshots', `${source.value}.json`);
      let snapshot;
      try {
        snapshot = JSON.parse((await readBounded(snapshotPath, PAGE_LIMIT)).toString('utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') {
          throw new CliError('snapshot_not_found', `Snapshot ${source.value} not found`, { exitCode: 3, retryable: false });
        }
        throw error;
      }
      if (!snapshot || typeof snapshot.text !== 'string' || sha256(snapshot.text) !== snapshot.sha256) {
        throw new CliError('snapshot_corrupt', `Snapshot ${source.value} hash mismatch`, { exitCode: 3, retryable: false });
      }
      return snapshot;
    }
    if (source.kind === 'file') {
      const candidate = resolve(config.cwd, source.value);
      if (!['.txt', '.md'].includes(extname(candidate).toLowerCase())) throw new Error('Source file must be .txt or .md');
      const path = await realpath(candidate);
      const roots = await Promise.all(config.paths.inputDirs.map((root) => realpath(root).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      })));
      if (!roots.some((root) => root && isWithin(root, path))) throw new Error('Source file is outside configured inputDirs');
      text = new TextDecoder('utf-8', { fatal: true }).decode(await readBounded(path, INPUT_LIMIT));
      provenance.name = basename(candidate);
    }
    if (source.kind === 'url') {
      if (active >= 4) throw new Error('Source reader has four active requests');
      const now = performance.now();
      while (recent.length && recent[0] <= now - URL_WINDOW_MS) recent.shift();
      if (recent.length >= URL_WINDOW_REQUESTS) throw new Error('Source reader exceeded 20 URL requests per 10 seconds');
      recent.push(now);
      active++;
      try {
        const { url } = await publicAddress(source.value, lookupFn, deadline(signal, timeoutMs));
        const profile = config.source.firecrawl;
        let article;
        if (profile) {
          const token = tokenFor(profile, config.env);
          try {
            article = await firecrawlArticle(url, { token, lookupFn, fetchFn, signal: deadline(signal, 33_000) });
          } catch {
            signal?.throwIfAborted();
          }
        }
        article ??= await directArticle(url, { lookupFn, request, signal: deadline(signal, timeoutMs) });
        const { text: body, ...details } = article;
        Object.assign(provenance, { url: url.href, ...details });
        text = body;
      } finally {
        active--;
      }
    }
    text = normalize(text);
    if (!text) throw new Error('Source is empty');
    if (Buffer.byteLength(text) > PAGE_LIMIT) throw new Error('Normalized source exceeds byte limit');
    return { kind: source.kind, provenance, text, sha256: sha256(text) };
  };
}
