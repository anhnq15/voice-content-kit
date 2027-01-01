#!/usr/bin/env node
// Summarize finished drafts of generated Tours: how often the AI wrote a usable page at the first try, and how many
// colors the kit removed from it. Reads run records only. docs/07-implementation/05-tasks/24-V38.md has the steps.
//
//   node scripts/tour-style-report.mjs --run-id ID[,ID] [--config PATH]
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/app/index.mjs';

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const PAGE_CODES = ['invalid_plan', 'tour_page_completed'];

/**
 * One row of a run. An answer to the page prompt ends as `tour_page_completed` or `invalid_plan`; attempts that
 * failed in the Gateway brought no answer and are not counted. Attempts after the accepted page are the camera plan.
 */
export function pageRow({ id, generation = {}, attempts = [] }) {
  const accepted = attempts.findIndex(({ code }) => code === 'tour_page_completed');
  const answers = attempts.slice(0, accepted < 0 ? attempts.length : accepted + 1).filter(({ code }) => PAGE_CODES.includes(code));
  const { message, violations } = generation.tourPageFeedback ?? {};
  const reasons = violations?.length ? [...new Set(violations.map(({ reason }) => reason))].join(', ') : message?.split('\n', 1)[0].slice(0, 120);
  const fixes = generation.tourColorFixes;
  return {
    runId: id, styleId: generation.styleId ?? 'classic', pageCalls: answers.length, first: answers[0]?.code === 'tour_page_completed', accepted: accepted >= 0,
    reasons: reasons ?? null, fixes: fixes ? ['classes', 'inline', 'css', 'attributes'].map((key) => fixes[key]) : null, calls: attempts.length,
  };
}

const cell = (value) => String(value).replaceAll('|', '\\|');

/** The rows as a Markdown table, with the measures of V38 below it. */
export function pageTable(rows) {
  const count = (test) => `${rows.filter(test).length} of ${rows.length}`;
  return [
    '| Run | Style | Page calls/first accepted | Last rejection | Fixes: classes, inline, css, attributes | All attempts |',
    '|---|---|---|---|---|---|',
    ...rows.map(({ runId, styleId, pageCalls, first, reasons, fixes, calls }) =>
      `| ${[runId, styleId, `${pageCalls}/${first ? 'yes' : 'no'}`, reasons ?? '-', fixes?.join(', ') ?? '-', calls].map(cell).join(' | ')} |`),
    '',
    `First page answer accepted: ${count(({ first }) => first)}`,
    `Page accepted after repairs: ${count(({ accepted }) => accepted)}`,
    `Pages with more than 20 color fixes: ${count(({ fixes }) => (fixes ?? []).reduce((sum, value) => sum + value, 0) > 20)}`,
  ].join('\n');
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: { 'run-id': { type: 'string' }, config: { type: 'string' } } });
  const ids = values['run-id']?.split(',') ?? [];
  if (!ids.length || ids.some((id) => !RUN_ID.test(id))) throw new Error('usage: tour-style-report.mjs --run-id ID[,ID] [--config PATH]');
  const { paths } = await loadConfig(values.config);
  console.log(pageTable(await Promise.all(ids.map(async (id) => pageRow(JSON.parse(await readFile(join(paths.runsDir, id, 'run.json'), 'utf8')))))));
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
