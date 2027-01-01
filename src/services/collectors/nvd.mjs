// Reads the NVD CVE API: one request at a time, page by page, with the pace and retries NVD asks for.
import { systemClock } from '../../adapters/http.mjs';
import { CliError } from '../cli-v1.mjs';

const NVD_URL = 'https://services.nvd.nist.gov/rest/json/cves/2.0';
const PAGE_SIZE = 200;
const SMALL_PAGE_SIZE = 100; // after a page that exceeded the byte limit of the reader
const PACE_MS = 6000; // NVD allows 5 requests per 30 seconds without a key
const REQUEST_MS = 30_000;
const RETRY_DELAYS_MS = [10_000, 30_000, 60_000];
const STEP_MS = 480_000;
// `http_error` is a failed connection or DNS lookup.
const RETRYABLE = /^(?:timeout|parse_error|http_error|http_403|http_429|http_5\d\d)$/u;

/** Pace and time limit are shared by all queries of one collection, which is one `ctx` object. */
const steps = new WeakMap();

function stepOf(ctx) {
  if (!steps.has(ctx)) {
    const clock = ctx.clock ?? systemClock;
    steps.set(ctx, { clock, signal: clock.deadline(ctx.signal, STEP_MS), nextStart: -Infinity });
  }
  return steps.get(ctx);
}

const searchOf = (params) => Object.entries(params)
  .map(([key, value]) => (value === true ? key : `${key}=${encodeURIComponent(value)}`)).join('&');

function parsePage(body) {
  let page;
  try {
    page = JSON.parse(body);
  } catch {
    return null;
  }
  return Array.isArray(page?.vulnerabilities) && Number.isInteger(page.totalResults) && page.totalResults >= 0 ? page : null;
}

/**
 * All records of one query, as NVD sends them. `query` names it in an error. A parameter with the value
 * `true` is sent without a value. A page that cannot be read fails the whole query: a part of a result would
 * look complete.
 */
export async function readNvd(ctx, { query, params }) {
  const step = stepOf(ctx);
  const records = [];
  let total = null;
  let pageSize = PAGE_SIZE;
  let attempt = 0;

  while (total === null || records.length < total) {
    let reason;
    let page = null;
    try {
      const wait = step.nextStart - step.clock.now();
      if (wait > 0) await step.clock.sleep(wait, step.signal);
      step.signal.throwIfAborted();
      const url = `${NVD_URL}?${searchOf({ ...params, resultsPerPage: pageSize, startIndex: records.length })}`;
      const { body } = await ctx.fetchPage(url, {
        signal: step.signal, timeoutMs: REQUEST_MS, onStart: () => { step.nextStart = step.clock.now() + PACE_MS; },
      });
      page = parsePage(body);
      // An empty page before the end would be asked for again without end.
      if (!page || (!page.vulnerabilities.length && records.length < page.totalResults)) {
        page = null;
        reason = 'parse_error';
      }
    } catch (error) {
      ctx.signal?.throwIfAborted();
      if (error.sourceSecurity) throw error;
      reason = step.signal.aborted ? 'timeout' : ctx.classifyHttpError(error);
    }
    if (page) {
      records.push(...page.vulnerabilities);
      total = page.totalResults;
      attempt = 0;
      continue;
    }
    if (reason === 'byte_limit' && pageSize > SMALL_PAGE_SIZE) {
      pageSize = SMALL_PAGE_SIZE;
      continue;
    }
    if (!step.signal.aborted && RETRYABLE.test(reason) && attempt < RETRY_DELAYS_MS.length) {
      try {
        await step.clock.sleep(RETRY_DELAYS_MS[attempt++], step.signal);
        continue;
      } catch {
        ctx.signal?.throwIfAborted();
        reason = 'timeout';
      }
    }
    throw new CliError('collector_fetch_failed', `NVD query ${query} failed at record ${records.length}: ${reason}`, {
      exitCode: 4,
      retryable: true,
      details: { collector: ctx.collector, query, startIndex: records.length, received: records.length, total, reason },
    });
  }
  return records;
}
