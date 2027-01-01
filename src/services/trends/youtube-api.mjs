import { ERROR_BODY_LIMIT, readResponse } from '../../adapters/http.mjs';
import { CliError } from '../cli-v1.mjs';
import { SourceFormatError } from './signals/shared.mjs';

const SOURCE = 'youtube-search';
const API = 'https://www.googleapis.com/youtube/v3';
const BODY_LIMIT = 2_000_000;
// Any public video works: an ID that no longer exists still gives a 200 answer with an empty list.
const CHECK_VIDEO_ID = 'jNQXAC9IVRw';

const perDay = (info) => /PerDay/.test(info.metadata?.quota_limit);

// The first matching row wins. `info` holds ErrorInfo reasons, `legacy` the reasons of `errors[]`.
const RULES = [
  { info: ['API_KEY_INVALID'], legacy: ['keyInvalid', 'keyExpired'], status: 'key_invalid' },
  { info: ['API_KEY_SERVICE_BLOCKED'], status: 'key_restricted', restriction: 'api' },
  { info: ['API_KEY_IP_ADDRESS_BLOCKED'], status: 'key_restricted', restriction: 'ip' },
  { info: ['API_KEY_HTTP_REFERRER_BLOCKED'], status: 'key_restricted', restriction: 'referrer' },
  { info: ['API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED'], status: 'key_restricted', restriction: 'app' },
  // Above `accessNotConfigured`, which Google also sends for a blocked or deleted project.
  { info: ['CONSUMER_SUSPENDED', 'CONSUMER_INVALID'], status: 'access_denied' },
  { info: ['SERVICE_DISABLED'], legacy: ['accessNotConfigured'], status: 'api_disabled' },
  {
    info: ['RESOURCE_QUOTA_EXCEEDED', 'RATE_LIMIT_EXCEEDED'],
    when: (info) => info.reason !== 'RATE_LIMIT_EXCEEDED' || perDay(info),
    legacy: ['quotaExceeded', 'dailyLimitExceeded'],
    status: 'quota_exceeded',
  },
  { info: ['RATE_LIMIT_EXCEEDED'], legacy: ['rateLimitExceeded', 'userRateLimitExceeded'], status: 'rate_limited' },
  { legacy: ['forbidden'], status: 'access_denied' },
];

const MESSAGES = {
  key_invalid: () => 'The YouTube API key is wrong or expired',
  key_restricted: (restriction) => `The YouTube API key is blocked by its ${restriction} restriction`,
  api_disabled: () => 'YouTube Data API v3 is not enabled for the project of this key',
  quota_exceeded: () => 'The daily YouTube quota is used up',
  rate_limited: () => 'YouTube received too many requests',
  access_denied: () => 'Google refused the request',
};

/**
 * A failed request. `status` is the conclusion about the key, or null when there is none.
 * `statusCode` is the HTTP status, or null when no answer arrived.
 */
export class YoutubeApiError extends Error {
  constructor({ status = null, restriction = null, reason = null, statusCode = null } = {}) {
    super(status ? MESSAGES[status](restriction)
      : statusCode ? `YouTube answered HTTP ${statusCode}` : 'YouTube could not be reached');
    this.name = 'YoutubeApiError';
    Object.assign(this, { status, restriction, reason, statusCode });
  }
}

/** What a Google error answer says about the key, or null. Google's own message is never read. */
export function classifyYoutubeError(httpStatus, bodyText) {
  // A server error says nothing about the key, and a body that fills the cap may have been cut.
  if (httpStatus < 400 || httpStatus >= 500 || Buffer.byteLength(bodyText) >= ERROR_BODY_LIMIT) return null;
  let error;
  try {
    error = JSON.parse(bodyText)?.error;
  } catch {
    return null;
  }
  const list = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item === 'object') : []);
  const infos = list(error?.details).filter((item) => item.domain === 'googleapis.com'
    && typeof item['@type'] === 'string' && item['@type'].endsWith('google.rpc.ErrorInfo'));
  const legacyReasons = list(error?.errors).map((item) => item.reason);
  for (const { info = [], when = () => true, legacy = [], status, restriction = null } of RULES) {
    const reason = infos.find((item) => info.includes(item.reason) && when(item))?.reason
      ?? legacyReasons.find((item) => legacy.includes(item));
    if (reason) return { status, restriction, reason };
  }
  return null;
}

/** One GET to the YouTube Data API. No error of this function carries the URL, which holds the key. */
export async function youtubeRequest(fetchImpl, path, params, key) {
  // Google documents no length or prefix, so only characters that no key can have are refused here.
  if (!/^[\x21-\x7e]+$/.test(key)) throw new YoutubeApiError({ status: 'key_invalid', reason: 'malformed' });
  const url = `${API}/${path}?${new URLSearchParams({ ...params, key })}`;
  let response;
  let body;
  try {
    // A redirect could carry the key to another host.
    response = await fetchImpl(url, { maxRedirects: 0, errorBody: true });
    if (response.ok) body = await readResponse(response.body, BODY_LIMIT);
  } catch {
    throw new YoutubeApiError();
  }
  const statusCode = response.status;
  if (!response.ok) {
    const text = await readResponse(response.body, ERROR_BODY_LIMIT).catch(() => '');
    throw new YoutubeApiError({ ...classifyYoutubeError(statusCode, text), statusCode });
  }
  let data;
  try {
    data = JSON.parse(body);
  } catch {
    throw Object.assign(new SourceFormatError('Response is not JSON'), { statusCode });
  }
  if (!Array.isArray(data?.items)) throw Object.assign(new SourceFormatError('Response has no items'), { statusCode });
  return data.items;
}

function checkFailed(httpStatus) {
  const [cause, message] = httpStatus === null ? ['network', 'YouTube could not be reached']
    : httpStatus >= 500 ? ['http', 'YouTube returned a server error']
      : ['unexpected_response', 'YouTube returned an answer the kit does not recognize'];
  return new CliError('signal_check_failed', message, {
    retryable: true, details: { source: SOURCE, cause, httpStatus },
  });
}

/**
 * Test a key with one `videos.list` call, which costs one shared quota unit. `valid` does not mean
 * that daily searches are left: `search.list` has its own quota.
 */
export async function checkYoutubeKey({ key, fetchImpl, now = new Date() }) {
  if (!key) {
    throw new CliError('credential_missing', 'CONTENTKIT_YOUTUBE_API_KEY is not set', { exitCode: 3 });
  }
  const result = { source: SOURCE, status: 'valid', usable: true, restriction: null, httpStatus: 200, reason: null };
  try {
    await youtubeRequest(fetchImpl, 'videos', { part: 'id', id: CHECK_VIDEO_ID }, key);
  } catch (error) {
    if (!error.status) throw checkFailed(error.statusCode ?? null);
    const { status, restriction, reason, statusCode } = error;
    Object.assign(result, { status, usable: false, restriction, httpStatus: statusCode, reason });
  }
  return { ...result, checkedAtUtc: now.toISOString() };
}
