import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { validate } from '../../contracts/index.mjs';
import { CliError } from '../cli-v1.mjs';
import { atomicWrite, json, readBounded, sha256 } from '../files.mjs';
import { DEFAULT_TRENDS_DIR } from './evidence-store.mjs';

const REPORT_LIMIT = 4_000_000;
const REPORT_ID = /^tr_[A-Za-z0-9_-]{1,125}$/;

function reportPath(trendReportId, dir) {
  if (!REPORT_ID.test(trendReportId)) {
    throw new CliError('invalid_arguments', 'Invalid trend report ID', { exitCode: 2 });
  }
  return join(dir, 'reports', `${trendReportId}.json`);
}

const notFound = (what) => new CliError('not_found', `Trend report ${what} not found`, { exitCode: 3 });

async function load(path) {
  return validate('trend-report/v1', JSON.parse((await readBounded(path, REPORT_LIMIT)).toString('utf8')), 'report');
}

const warnInvalid = (name) => process.emitWarning(`Trend report ${name} is not a valid report and was skipped`);

/** Newest first. A broken file is reported through `onInvalid` and never hides the others. */
async function loadAll(dir, onInvalid = warnInvalid) {
  const names = await readdir(join(dir, 'reports')).catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return [];
  });
  const reports = await Promise.all(names.filter((name) => name.endsWith('.json') && REPORT_ID.test(name.slice(0, -5)))
    .map((name) => load(join(dir, 'reports', name)).catch(() => {
      onInvalid(name);
      return null;
    })));
  return reports.filter(Boolean).sort((a, b) => Date.parse(b.generatedAtUtc) - Date.parse(a.generatedAtUtc)
    || b.trendReportId.localeCompare(a.trendReportId));
}

export const topicCount = (report) => report.groups.reduce((sum, group) => sum + group.topics.length, 0);

/** Schema plus the cross-document rules of `validateTrendReport` in the Studio contracts. */
export function checkReport(report, evidence) {
  validate('trend-report/v1', report, 'report');
  if (report.evidenceId !== evidence.evidenceId) throw new Error('report/evidenceId does not match the evidence bundle');
  const refs = new Set(evidence.signals.map((signal) => signal.ref));
  const groups = new Set();
  for (const group of report.groups) {
    if (groups.has(group.topicGroup)) throw new Error(`report/groups repeats topicGroup ${group.topicGroup}`);
    groups.add(group.topicGroup);
    for (const item of group.topics.flatMap((topic) => topic.evidence)) {
      if (item.origin === 'signal' && !refs.has(item.ref)) throw new Error(`ref ${item.ref} is not in evidence.signals`);
    }
  }
  return report;
}

export async function readReport(idOrLatest, { dir = DEFAULT_TRENDS_DIR, onInvalid } = {}) {
  if (idOrLatest === 'latest') {
    const [latest] = await loadAll(dir, onInvalid);
    if (!latest) throw notFound('latest');
    return latest;
  }
  return load(reportPath(idOrLatest, dir)).catch((error) => {
    if (error.code === 'ENOENT') throw notFound(idOrLatest);
    throw error;
  });
}

/** @returns {Promise<{path: string, digest: string}>} digest is the SHA-256 of the stored file. */
export async function writeReport(report, { dir = DEFAULT_TRENDS_DIR } = {}) {
  validate('trend-report/v1', report, 'report');
  const path = reportPath(report.trendReportId, dir);
  await mkdir(join(dir, 'reports'), { recursive: true, mode: 0o700 });
  const data = json(report);
  await atomicWrite(path, data);
  return { path, digest: sha256(data) };
}

export async function listReports({ limit = 20, dir = DEFAULT_TRENDS_DIR, onInvalid } = {}) {
  return (await loadAll(dir, onInvalid)).slice(0, limit).map((report) => ({
    trendReportId: report.trendReportId,
    generatedAtUtc: report.generatedAtUtc,
    validUntilUtc: report.validUntilUtc,
    provider: report.provider,
    researchMode: report.researchMode,
    topicCount: topicCount(report),
  }));
}
