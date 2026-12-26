import { readResponse } from '../../../adapters/http.mjs';
import { safeCanonicalItemUrl } from '../../collectors/common.mjs';

const BODY_LIMIT = 2_000_000;
const TITLE_LIMIT = 300;

export class SourceFormatError extends Error {}

/** One GET through the injected fetch; the message of a failure never carries the URL. */
export async function readBody(fetchImpl, url) {
  const response = await fetchImpl(url);
  if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status}`), { statusCode: response.status });
  return { body: await readResponse(response.body, BODY_LIMIT), type: response.headers.get('content-type') ?? '', finalUrl: response.url || url };
}

export async function readJson(fetchImpl, url) {
  const { body } = await readBody(fetchImpl, url);
  try {
    return JSON.parse(body);
  } catch {
    throw new SourceFormatError('Response is not JSON');
  }
}

export function failureWarning(source, error, label) {
  const format = error instanceof SourceFormatError;
  const reason = format ? error.message
    : (error?.statusCode ? `HTTP ${error.statusCode}` : 'Source could not be read');
  return {
    source,
    code: format ? 'source_format_changed' : 'source_unavailable',
    message: label ? `${label}: ${reason}` : reason,
  };
}

export function notConfigured(source, message) {
  return { signals: [], warnings: [{ source, code: 'source_not_configured', message }] };
}

export function makeSignal(source, now, { title, url = null, topicGroupHint = null, metric, value = null }) {
  const safe = url ? safeCanonicalItemUrl(url) : null;
  return {
    source,
    title: String(title).replace(/\s+/g, ' ').trim().slice(0, TITLE_LIMIT),
    url: safe?.ok && safe.canonicalUrl.length <= 2048 ? safe.canonicalUrl : null,
    observedAtUtc: now.toISOString(),
    topicGroupHint,
    metric: { name: metric, value: Number.isFinite(value) ? value : null },
  };
}

export async function mapLimit(items, limit, work) {
  const results = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  }));
  return results;
}

/** Seed keywords of every content group, capped per group. */
export function seedsOf(config, perGroup) {
  return config.groups.flatMap(({ topicGroup, seedKeywords }) => seedKeywords.slice(0, perGroup)
    .map((seed) => ({ topicGroup, seed })));
}
