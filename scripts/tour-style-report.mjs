#!/usr/bin/env node
// Summarize finished drafts of generated Tours: how often the AI wrote a usable page at the first try, and how many
// colors the kit removed from it. Reads run records only. docs/07-implementation/05-tasks/24-V38.md has the steps.
//
//   node scripts/tour-style-report.mjs --run-id ID[,ID] [--config PATH]
//
// With --replay the stored pages are drawn with the tokens and fonts of another style and audited again, which shows
// whether a wider font breaks their layout. It calls no AI and changes no run.
//
//   node scripts/tour-style-report.mjs --replay --style ID --run-id ID[,ID] [--config PATH]
import { readFile, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/app/index.mjs';
import { generatedTourPage } from '../src/services/media/generated-tour.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';
import { auditTourTiles } from '../src/services/media/tour-audit.mjs';
import { normalizeTourColors } from '../src/services/media/tour-colors.mjs';
import { loadVisualStyle } from '../src/services/visual-styles.mjs';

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

/** What breaks when the stored page of a run is drawn in a style: { runId, violations: [{ tile, reason, text }] }. */
export async function replayPage({ id, generation = {}, video }, { tokens }, browserExecutable) {
  const { tourPage, tourTheme, contentMode } = generation;
  if (!tourPage?.html) throw new Error(`Run ${id} has no stored Tour page`);
  // A page written for `classic` still has its fixed colors; on a cleaned page this changes nothing.
  const { pages, pageViewports, tiles } = await generatedTourPage(normalizeTourColors(tourPage.html).html, { theme: tourTheme ?? 'repo', contentMode, tokens });
  const violations = [];
  for (const [pageId, html] of pages) {
    violations.push(...await auditTourTiles(html, tiles.filter((tile) => tile.pageId === pageId), pageViewports.get(pageId),
      { browserExecutable, chibi: Boolean(video?.settings?.chibiProfile) }));
  }
  return { runId: id, violations };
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

/** The result of a replay as a Markdown table. */
export function replayTable(styleId, rows) {
  return [
    '| Run | Style | Layout | Tiles that break |',
    '|---|---|---|---|',
    ...rows.map(({ runId, violations }) => `| ${[runId, styleId, violations.length ? 'broken' : 'kept',
      [...new Set(violations.map(({ tile, reason }) => `${tile} (${reason})`))].join(', ') || '-'].map(cell).join(' | ')} |`),
    '',
    `Pages that keep their layout: ${rows.filter(({ violations }) => !violations.length).length} of ${rows.length}`,
  ].join('\n');
}

async function main(argv) {
  const { values } = parseArgs({ args: argv, options: {
    'run-id': { type: 'string' }, config: { type: 'string' }, replay: { type: 'boolean' }, style: { type: 'string' },
  } });
  const ids = values['run-id']?.split(',') ?? [];
  if (!ids.length || ids.some((id) => !RUN_ID.test(id)) || Boolean(values.replay) !== Boolean(values.style)) {
    throw new Error('usage: tour-style-report.mjs [--replay --style ID] --run-id ID[,ID] [--config PATH]');
  }
  const { paths, tools } = await loadConfig(values.config);
  const runs = await Promise.all(ids.map(async (id) => ({ ...JSON.parse(await readFile(join(paths.runsDir, id, 'run.json'), 'utf8')), id })));
  if (!values.replay) return console.log(pageTable(runs.map(pageRow)));
  if (values.style === 'classic') throw new Error('--style must be a style other than classic, whose pages have their own colors');
  const style = await loadVisualStyle(values.style);
  const browser = tools?.browserBin ?? await findBrowser(process.env);
  const rows = [];
  for (const run of runs) rows.push(await replayPage(run, style, browser));
  console.log(replayTable(style.id, rows));
}

if (process.argv[1] && await realpath(process.argv[1]) === await realpath(fileURLToPath(import.meta.url))) {
  try {
    await main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
