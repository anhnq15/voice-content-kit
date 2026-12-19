import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { openBrowser } from '@remotion/renderer';
import { auditPage } from '../runtime/layout-audit.mjs';
import {
  layoutViolationError, overlapsPresenterBand, PRESENTER_ZONE,
} from '../src/services/media/presenter-zone.mjs';
import { findBrowser } from '../src/services/media/settings.mjs';

let browser;
let dir;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'contentkit-audit-'));
  browser = await openBrowser('chrome', { browserExecutable: await findBrowser(process.env) });
});

after(async () => {
  await browser?.close({ silent: true });
  await rm(dir, { recursive: true, force: true });
});

let pageCount = 0;
async function audit(body, options, { width = 1080, height = 1920 } = {}) {
  const file = join(dir, `page-${++pageCount}.html`);
  await writeFile(file, `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; width: ${width}px; height: ${height}px; font: 48px/1.2 sans-serif; }
    .abs { position: absolute; left: 64px; width: 900px; margin: 0; }
  </style></head><body>${body}</body></html>`);
  const page = await browser.newPage({
    context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
  });
  try {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto({ url: pathToFileURL(file).href, timeout: 10000 });
    return await auditPage(page, options);
  } finally {
    await page.close();
  }
}

const reasons = (result) => result.violations.map(({ id, reason }) => `${id}:${reason}`).sort();

test('presenter zone matches the shared contract', () => {
  assert.deepEqual(PRESENTER_ZONE, {
    band: { y: 1536, height: 384 },
    chibi: { x: 24, y: 1550, width: 240, height: 360 },
    caption: { x: 290, width: 750, maxLines: 2 },
  });
  assert.ok(Object.isFrozen(PRESENTER_ZONE.band));
  assert.equal(PRESENTER_ZONE.band.y + PRESENTER_ZONE.band.height, 1920);
  assert.equal(overlapsPresenterBand({ x: 0, y: 1500, width: 100, height: 100 }), true);
  assert.equal(overlapsPresenterBand({ x: 0, y: 1400, width: 100, height: 136 }), false);
});

test('a bullet running down to y=1600 overlaps the presenter band only when chibi is on', async () => {
  const body = `
    <h1 id="title" class="abs" style="top:200px">Bốn vấn đề thường gặp</h1>
    <ul id="items" class="abs" style="top:1300px; padding:0; list-style:none">
      <li id="item-1" style="height:150px">Agent hiểu sai yêu cầu</li>
      <li id="item-2" style="height:150px">Thiết kế hệ thống thiếu cấu trúc</li>
    </ul>`;
  const on = await audit(body, { chibi: true });
  assert.deepEqual(reasons(on), ['item-2:overlaps-presenter-band']);
  assert.equal(on.boxes['item-2'].y, 1450);
  assert.equal(on.boxes['item-2'].y + on.boxes['item-2'].height, 1600);
  assert.ok(on.violations[0].text.includes('Thiết kế'));
  const off = await audit(body, { chibi: false });
  assert.deepEqual(off.violations, []);
  assert.deepEqual(Object.keys(off.boxes).sort(), ['item-1', 'item-2', 'items', 'title']);
});

test('an element with display:none is reported as hidden', async () => {
  const result = await audit(`
    <h1 id="title" class="abs" style="top:200px">Tiêu đề</h1>
    <p id="ghost" class="abs" style="top:400px; display:none">Không hiện</p>
    <div id="invisible" class="abs" style="top:600px; visibility:hidden"><span>Ẩn</span></div>`, { chibi: false });
  assert.deepEqual(reasons(result), ['ghost:hidden', 'invisible:hidden']);
});

test('text outside the tile and tiny elements are reported', async () => {
  const result = await audit(`
    <p class="abs" style="top:1880px">Dòng chữ tràn khỏi khung</p>
    <span id="dot" class="abs" style="top:300px; width:6px; height:6px; display:block"></span>`, { chibi: false });
  assert.deepEqual(reasons(result), ['dot:too-small', 'text-1:outside-viewport']);
});

test('auditing one tile of a tall page uses tile coordinates', async () => {
  const result = await audit(`
    <section id="tile-1" style="position:relative; height:1920px"><h2 id="a" style="margin:0; padding-top:100px">Một</h2></section>
    <section id="tile-2" style="position:relative; height:1920px"><h2 id="b" style="position:absolute; top:1700px; margin:0">Hai</h2></section>`,
  { chibi: true, root: '#tile-2' }, { height: 3840 });
  assert.deepEqual(Object.keys(result.boxes), ['b']);
  assert.equal(result.boxes.b.y, 1700);
  assert.deepEqual(reasons(result), ['b:overlaps-presenter-band']);
});

test('layout violations become a layout_violation CliError for the AI repair step', () => {
  const violations = [{ id: 'item-2', reason: 'overlaps-presenter-band', text: 'Thiết kế hệ thống' }];
  const error = layoutViolationError(violations, { page: 'tour-page' });
  assert.equal(error.name, 'CliError');
  assert.equal(error.code, 'layout_violation');
  assert.deepEqual(error.details, { page: 'tour-page', violations });
  assert.match(error.message, /item-2: overlaps-presenter-band \("Thiết kế hệ thống"\)/);
});
