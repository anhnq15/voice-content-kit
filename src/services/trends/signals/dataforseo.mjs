import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { deadline, readResponse } from '../../../adapters/http.mjs';
import { atomicWrite, json, readBounded } from '../../files.mjs';
import { withRunLock } from '../../lock.mjs';
import { makeSignal, notConfigured } from './shared.mjs';

const SOURCE = 'dataforseo';
const API = 'https://api.dataforseo.com/v3/';
const DAY_MS = 86_400_000;
const VIETNAM_OFFSET_MS = 7 * 3_600_000;
// A live Google Trends task averages up to 32 seconds.
const TIMEOUT_MS = 60_000;
const BODY_LIMIT = 8_000_000;
const HISTORY_DAYS = 180;
const LOCK_TIMEOUT_MS = 10_000;
// Google Trends gives whole scores of 0 to 100 relative to the largest keyword of the call. Below this level one
// step of the score is a change of 20 percent or more.
const MIN_SCORE = 5;
// Transport errors in a row after which the network is taken as down.
const MAX_LOST = 2;
const CHANGE_DAYS = [7, 30, 90];
const VIDEOS = 10;
// Prices of the Live method in USD, read from dataforseo.com/pricing on 2027-01-01.
const VOLUME = { path: 'keywords_data/google_ads/search_volume/live', estimate: 0.09 };
const TRENDS = { path: 'keywords_data/google_trends/explore/live', estimate: 0.011 };
const YOUTUBE = { path: 'serp/youtube/organic/live/advanced', estimate: 0.002 };
const VOLUME_KEYWORDS = 1000;
const TRENDS_KEYWORDS = 5;
const OK = 20000;
const NO_RESULTS = 40102;
// status_code values about the account, which every other call would repeat.
const ACCOUNT_CODES = new Set([40100, 40104, 40200, 40201, 40202, 40203, 40204, 40207, 40208, 40209, 40210]);
const UNBILLED_HTTP = new Set([401, 402, 403, 404]);

const warning = (code, message) => ({ source: SOURCE, code, message });
const budgetReached = (limit) => warning('dataforseo_budget_reached', `DataForSEO calls stopped at ${limit}`);
const micro = (usd) => Math.round(usd * 1_000_000);
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Keywords of every group, the first of each group before the second, so a limit leaves no group out. */
function keywordsOf(groups) {
  const found = new Map();
  const longest = Math.max(0, ...groups.map(({ seedKeywords }) => seedKeywords.length));
  for (let index = 0; index < longest; index++) {
    for (const { topicGroup, seedKeywords } of groups) {
      const seed = seedKeywords[index]?.replace(/\s+/g, ' ').trim();
      if (seed && !found.has(seed)) found.set(seed, topicGroup);
    }
  }
  return [...found].map(([seed, topicGroup]) => ({ seed, topicGroup }));
}

/** Endpoints that decode `%##` in a keyword and read `+` as a space take both characters encoded. */
const encoded = (text) => text.replace(/%/g, '%25').replace(/\+/g, '%2B');

/** What Google Ads takes: 80 characters, 10 words, no special symbols. */
function volumeKeyword(seed) {
  const fits = seed.length <= 80 && seed.split(' ').length <= 10 && /^[\p{L}\p{M}\p{N} .+\-#&'_/]+$/u.test(seed);
  return fits ? seed.toLowerCase() : null;
}

/** What Google Trends takes: 2 to 100 characters, and no operator characters. A hyphen reads as a space. */
function trendsKeyword(seed) {
  const text = seed.replace(/[-,]/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length > 1 && text.length <= 100 && !/[<>|\\"+=~!:*()[\]{}]/.test(text) ? text : null;
}

/** Keywords one endpoint accepts, each with the seeds it stands for. */
function prepare(keywords, clean) {
  const sent = new Map();
  let skipped = false;
  for (const keyword of keywords) {
    const text = clean(keyword.seed);
    if (text === null) skipped = true;
    else sent.set(text, [...(sent.get(text) ?? []), keyword]);
  }
  return { entries: [...sent], skipped };
}

const chunks = (items, size) => Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

/** Percent change of the mean of the last `days` days against the `days` before; null without enough data. */
function change(points, end, days) {
  const means = [0, 1].map((back) => {
    const to = end - back * days * DAY_MS;
    const window = points.filter(({ time }) => time <= to && time > to - days * DAY_MS);
    const values = window.map(({ value }) => value).filter((value) => value !== null);
    if (!values.length || values.length * 2 < window.length) return null;
    return values.reduce((sum, value) => sum + value, 0) / values.length;
  });
  const [current, previous] = means;
  if (current === null || previous === null || Math.max(current, previous) < MIN_SCORE) return null;
  return Math.round((current / previous - 1) * 1000) / 10;
}

function callsOf(settings, keywords, now) {
  const place = { location_code: settings.locationCode, language_code: settings.languageCode };
  const signal = (keyword, metric, value, extra) => makeSignal(SOURCE, now, {
    title: keyword.seed, topicGroupHint: keyword.topicGroup, metric, value, ...extra,
  });
  // Yesterday in Vietnam is the last day with a whole day of data.
  const end = Date.parse(utcDate(now.getTime() + VIETNAM_OFFSET_MS)) - DAY_MS;
  const volume = prepare(keywords, volumeKeyword);
  const trends = prepare(keywords, trendsKeyword);

  const volumeCalls = chunks(volume.entries, VOLUME_KEYWORDS).map((batch) => ({
    ...VOLUME,
    task: { ...place, keywords: batch.map(([text]) => encoded(text)) },
    read(result) {
      const found = new Map(result.map((item) => [String(item?.keyword).toLowerCase(), item?.search_volume]));
      return batch.flatMap(([text, seeds]) => (Number.isFinite(found.get(text))
        ? seeds.map((keyword) => signal(keyword, 'search_volume', found.get(text))) : []));
    },
  }));
  const trendCalls = chunks(trends.entries, TRENDS_KEYWORDS).map((batch) => ({
    ...TRENDS,
    task: {
      ...place, type: 'web', keywords: batch.map(([text]) => text),
      date_from: utcDate(end - (HISTORY_DAYS - 1) * DAY_MS), date_to: utcDate(end),
    },
    read(result) {
      const graph = result[0]?.items?.find((item) => item?.type === 'google_trends_graph');
      if (!graph) return [];
      return batch.flatMap(([, seeds], column) => {
        const points = graph.data.map((point) => ({
          time: Date.parse(point.date_from),
          // A score of 0 means Google Trends had not enough data.
          value: !point.missing_data && point.values?.[column] > 0 ? point.values[column] : null,
        }));
        return CHANGE_DAYS.flatMap((days) => {
          const percent = change(points, end, days);
          return percent === null ? [] : seeds.map((keyword) => signal(keyword, `trend_change_${days}d`, percent));
        });
      });
    },
  }));
  const videoCalls = keywords.filter(({ seed }) => seed.length <= 700).map((keyword) => ({
    ...YOUTUBE,
    task: { ...place, keyword: encoded(keyword.seed), block_depth: 20 },
    read(result) {
      return (result[0]?.items ?? [])
        .filter((item) => item?.type === 'youtube_video' && item.title && item.url)
        .slice(0, VIDEOS)
        .map((item) => makeSignal(SOURCE, now, {
          title: item.title, url: item.url, topicGroupHint: keyword.topicGroup, metric: 'view_count', value: item.views_count,
        }));
    },
  }));
  return { calls: [...volumeCalls, ...trendCalls, ...videoCalls], skipped: volume.skipped || trends.skipped };
}

/** Spend of one Vietnam day. Every change is made under a file lock shared by all processes. */
function spendLedger(dir, now) {
  const root = join(dir, SOURCE);
  const path = join(root, `spend-${utcDate(now.getTime() + VIETNAM_OFFSET_MS)}.json`);
  async function update(decide) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    return withRunLock(join(root, 'spend.lock'), async () => {
      let spent = 0;
      try {
        spent = JSON.parse((await readBounded(path, 4096)).toString('utf8')).spentUsd;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
      if (!Number.isFinite(spent) || spent < 0) throw new Error('Invalid spend ledger');
      const next = decide(micro(spent));
      if (next === null) return false;
      await atomicWrite(path, json({ spentUsd: Math.max(0, next) / 1_000_000 }));
      return true;
    // A lock whose dead owner's PID now belongs to another program is never released.
    }, { wait: true, signal: AbortSignal.timeout(LOCK_TIMEOUT_MS) });
  }
  return {
    /** Counts the estimate as spent before the call, so a lost answer stays counted. */
    reserve: (estimate, budget) => update((spent) => (spent + micro(estimate) > micro(budget) ? null : spent + micro(estimate))),
    settle: (estimate, cost) => update((spent) => spent - micro(estimate) + micro(cost)),
  };
}

/** One task. Returns its result or a warning, the cost when known, and whether later calls are pointless. */
async function post(fetchImpl, { path, task }, authorization, signal) {
  let response;
  let body;
  try {
    response = await fetchImpl(API + path, {
      method: 'POST',
      headers: { Authorization: authorization, 'Content-Type': 'application/json' },
      body: JSON.stringify([task]),
      redirect: 'manual',
      signal: deadline(signal, TIMEOUT_MS),
    });
    body = await readResponse(response.body, BODY_LIMIT);
  } catch {
    // The text of a transport error is not repeated: it is not ours.
    if (!response || response.ok) return { warning: warning('source_unavailable', 'DataForSEO could not be read'), lost: true };
  }
  let answer;
  try {
    answer = JSON.parse(body);
  } catch {
    answer = undefined;
  }
  const cost = Number.isFinite(answer?.cost) && answer.cost >= 0 ? answer.cost : undefined;
  if (!response.ok) {
    return {
      cost: cost ?? (UNBILLED_HTTP.has(response.status) ? 0 : undefined),
      warning: warning(`dataforseo_http_${response.status}`, `DataForSEO answered HTTP ${response.status}`),
      stop: true,
    };
  }
  const item = answer?.tasks?.[0];
  const status = answer?.status_code === OK ? item?.status_code : answer?.status_code;
  if (status === NO_RESULTS) return { cost, result: [] };
  if (Number.isInteger(status) && status !== OK) {
    return {
      cost,
      warning: warning(`dataforseo_status_${status}`, `DataForSEO answered status_code ${status}`),
      stop: ACCOUNT_CODES.has(status),
    };
  }
  if (status !== OK || !Array.isArray(item.result)) {
    return { cost, warning: warning('source_format_changed', 'DataForSEO answered in an unknown format') };
  }
  return { cost, result: item.result };
}

export async function collect({ config, fetchImpl, now }) {
  const { login, password, dir, maxRequestsPerRun, dailyBudgetUsd, ...settings } = config.dataforseo ?? {};
  if (!login || !password) {
    return notConfigured(SOURCE, 'CONTENTKIT_DATAFORSEO_LOGIN and CONTENTKIT_DATAFORSEO_PASSWORD are not both set');
  }
  const keywords = keywordsOf(config.groups);
  if (!keywords.length) return notConfigured(SOURCE, 'No seed keywords in the trends config');

  const { calls, skipped } = callsOf(settings, keywords, now);
  const authorization = `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;
  const ledger = spendLedger(dir, now);
  const signals = [];
  const warnings = skipped
    ? [warning('dataforseo_keyword_skipped', 'Some keywords hold characters or lengths DataForSEO refuses')] : [];
  let made = 0;
  let lost = 0;
  try {
    for (const call of calls) {
      if (config.signal?.aborted) break;
      if (made >= maxRequestsPerRun) {
        warnings.push(budgetReached('trends.dataforseo.maxRequestsPerRun'));
        break;
      }
      if (!await ledger.reserve(call.estimate, dailyBudgetUsd)) {
        warnings.push(budgetReached('trends.dataforseo.dailyBudgetUsd'));
        break;
      }
      made += 1;
      const outcome = await post(fetchImpl, call, authorization, config.signal);
      if (outcome.warning) warnings.push(outcome.warning);
      if (outcome.result) {
        try {
          signals.push(...call.read(outcome.result));
        } catch {
          warnings.push(warning('source_format_changed', 'DataForSEO answered in an unknown format'));
        }
      }
      // Last, so an answer already paid for is kept when the ledger fails.
      if (outcome.cost !== undefined) await ledger.settle(call.estimate, outcome.cost);
      lost = outcome.lost ? lost + 1 : 0;
      if (outcome.stop || lost >= MAX_LOST) break;
    }
  } catch {
    // Without a ledger the daily limit cannot be kept, so no further call is made.
    warnings.push(warning('dataforseo_ledger_unreadable', 'The DataForSEO spend ledger could not be read or written'));
  }
  return { signals, warnings };
}
