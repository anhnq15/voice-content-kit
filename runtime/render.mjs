import { appendFile, readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { auditLibraryPresenter, auditPage, MIN_SIZE } from './layout-audit.mjs';
import { auditFramePage } from '../src/services/media/frame-ai.mjs';

/**
 * Full Chrome (unlike chrome-headless-shell) keeps its default 756x556 window however large the page's
 * emulated viewport is, and may capture a frame before layers below that window are painted: captions and
 * logos near the bottom edge then disappear on some frames. The window therefore covers the whole video,
 * and the pages auditPages measures, plus room for the browser's own toolbar.
 */
const TOOLBAR = 400;
const windowFlags = ({ width, height }) => ({
  flags: { 'window-size': `${Math.max(width, 1080)},${Math.max(height, 1920) + TOOLBAR}` },
});

const [action, bundleDir, inputFile, outputLocation, browserExecutable] = process.argv.slice(2);
if (action === 'bundle') {
  const { bundle } = await import('@remotion/bundler');
  const composition = inputFile ?? 'editorial-slides';
  if (!['editorial-slides', 'html-tour', 'frame', 'ads-video'].includes(composition)) throw new Error('Unknown composition');
  const entryPoint = fileURLToPath(new URL(`./${composition}.jsx`, import.meta.url));
  // First-party runtime sources, including the ported legacy components in runtime/legacy/.
  const runtimeDir = fileURLToPath(new URL('./', import.meta.url));
  const firstParty = (file) => file.startsWith(runtimeDir) && !file.slice(runtimeDir.length).split(/[\\/]/).includes('node_modules');
  await bundle({
    entryPoint, outDir: bundleDir, enableCaching: false, publicDir: null,
    webpackOverride(config) {
      for (const rule of config.module.rules) {
        if (rule?.test instanceof RegExp && rule.exclude instanceof RegExp) {
          const excluded = rule.exclude;
          // A global npm install puts this first-party JSX/TSX under node_modules.
          rule.exclude = (file) => !firstParty(file) && excluded.test(file);
        }
      }
      return config;
    },
  });
} else if (action === 'render') {
  const { makeCancelSignal, openBrowser, selectComposition, renderMedia } = await import('@remotion/renderer');
  const inputProps = JSON.parse(await readFile(inputFile, 'utf8'));
  // Render probe for tests and diagnosis: compositions that support it log one
  // "contentkit-probe {json}" line per frame, written here as JSON lines.
  const probeFile = process.env.CONTENTKIT_RENDER_PROBE;
  const probeLines = [];
  if (probeFile) inputProps.probe = true;
  const chromiumOptions = windowFlags(inputProps.renderer);
  const options = { serveUrl: bundleDir, inputProps, browserExecutable, chromiumOptions,
    ...(probeFile && { onBrowserLog: ({ text }) => {
      if (text.startsWith('contentkit-probe ')) probeLines.push(text.slice('contentkit-probe '.length));
    } }) };
  const { cancelSignal, cancel } = makeCancelSignal();
  process.on('SIGTERM', cancel);
  let browser;
  try {
    if (inputProps.generatedTour || (inputProps.frameConfig?.scripted && inputProps.renderer?.chibi)
        || inputProps.library?.presenterZone) {
      browser = await openBrowser('chrome', { browserExecutable, chromiumOptions });
      options.puppeteerInstance = browser;
      await auditPages(browser, bundleDir, inputProps);
    }
    const composition = await selectComposition({ ...options, id: inputProps.renderer.composition });
    // Browser tabs drawing frames at once. Every composition seeks its pages by frame time, so the
    // tabs do not share state; the default stays 1 until a host has been checked against the goldens.
    // More tabs than CPUs only adds memory pressure, so the request is capped at the CPU count.
    const tabs = Number.parseInt(process.env.CONTENTKIT_RENDER_CONCURRENCY ?? '', 10);
    const concurrency = Number.isInteger(tabs) && tabs >= 1 ? Math.min(tabs, 16, availableParallelism()) : 1;
    await renderMedia({ ...options, composition, outputLocation, cancelSignal, codec: 'h264',
      x264Preset: 'veryfast', pixelFormat: 'yuv420p', muted: true, concurrency, logLevel: 'error' });
  } finally {
    process.removeListener('SIGTERM', cancel);
    await browser?.close({ silent: true });
    if (probeFile) await appendFile(probeFile, probeLines.map((line) => `${line}\n`).join(''));
  }
} else {
  throw new Error('Expected bundle or render');
}

/**
 * Load each page a render depends on in Chromium and audit its layout before
 * the first frame is drawn (runtime/layout-audit.mjs). Generated Tour pages
 * also get their focus boxes measured here; a focus target that is hidden,
 * outside the viewport or too small stops the render with layout_violation.
 * Frame pages join this step once their pages are audited (presenter-zone plan).
 */
async function auditPages(browser, bundleDir, inputProps) {
  const results = {};
  if (inputProps.generatedTour) results.tour = await auditTourPage(browser, bundleDir, inputProps.scenes);
  if (inputProps.frameConfig?.scripted && inputProps.renderer?.chibi && inputProps.scenes.some(({ chibi }) => chibi)) {
    results.frame = await auditFramePages(browser, bundleDir, inputProps.scenes);
  }
  if (inputProps.library?.presenterZone) {
    results.library = await auditLibraryPages(browser, bundleDir, inputProps.scenes, inputProps.library);
  }
  return results;
}

/**
 * Frame library pages shown with Chibi: at 25%, 50% and 90% of the pack
 * timeline, no text outside the pack's presenter zone may sit under the
 * presenter art, and the art stays in frame (runtime/layout-audit.mjs).
 */
async function auditLibraryPages(browser, bundleDir, scenes, { presenterZone, seconds }) {
  const failed = [];
  for (const { id } of scenes) {
    const page = await browser.newPage({
      context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
    });
    try {
      await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await page.goto({ url: pathToFileURL(join(bundleDir, 'public', 'kit-frame', `${id}.html`)).href, timeout: 10000 });
      for (const point of [0.25, 0.5, 0.9]) {
        await page.evaluate((time) => new Promise((resolve, reject) => {
          const onMessage = ({ data }) => {
            if (data?.type !== 'contentkit.frame.ready' || data.id !== 'audit') return;
            window.removeEventListener('message', onMessage);
            if (data.error) reject(new Error(data.error));
            else resolve();
          };
          window.addEventListener('message', onMessage);
          window.postMessage({ type: 'contentkit.frame.seek', id: 'audit', seconds: time }, '*');
        }), seconds * point);
        const { violations } = await auditLibraryPresenter(page, presenterZone);
        failed.push(...violations.map((entry) => `${id}/${entry.id} (${entry.reason})`));
      }
    } finally {
      await page.close();
    }
  }
  if (failed.length) throw new Error(`layout_violation: Frame library content meets the presenter: ${[...new Set(failed)].join(', ')}`);
  return { pages: scenes.length };
}

/**
 * Generated Frame pages shown with Chibi keep the presenter band y >= 1536
 * clear at their final hold; a page that reaches into it stops the render.
 */
async function auditFramePages(browser, bundleDir, scenes) {
  const band = [];
  for (const id of new Set(scenes.filter(({ chibi }) => chibi).map(({ page }) => page))) {
    const page = await browser.newPage({
      context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
    });
    try {
      await page.setViewport({ width: 1080, height: 1920, deviceScaleFactor: 1 });
      await page.goto({ url: pathToFileURL(join(bundleDir, 'public', 'kit-frame', `${id}.html`)).href, timeout: 10000 });
      const { violations } = await auditFramePage(page, { chibi: true });
      band.push(...violations.filter(({ reason }) => reason === 'overlaps-presenter-band').map((entry) => `${id}/${entry.id}`));
    } finally {
      await page.close();
    }
  }
  if (band.length) throw new Error(`layout_violation: Frame content reaches into the presenter band: ${band.join(', ')}`);
  return { pages: band };
}

async function auditTourPage(browser, bundleDir, scenes) {
  const page = await browser.newPage({
    context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
  });
  try {
    const { viewport, page: id } = scenes[0];
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.goto({ url: pathToFileURL(join(bundleDir, 'public', 'kit-tour', `${id}.html`)).href, timeout: 10000 });
    // Reveal every focus target and give it an id the audit can report on.
    const targets = await page.evaluate((focusIds) => {
      const nodes = Array.from(document.querySelectorAll('[data-contentkit-focus]'));
      for (const node of nodes) node.removeAttribute('data-contentkit-hidden');
      return focusIds.map((focusId) => {
        const node = nodes.find((element) => element.dataset.contentkitFocus === focusId);
        if (!node) return null;
        if (!node.id) node.id = `contentkit-focus-${focusId}`;
        return node.id;
      });
    }, scenes.map(({ focusId }) => focusId));
    const audit = await auditPage(page, { chibi: false, width: viewport.width, height: viewport.height });
    const failed = [];
    for (const [index, target] of targets.entries()) {
      const violation = target && audit.violations.find((entry) => entry.id === target);
      const box = target && audit.boxes[target];
      const reason = violation?.reason ?? (!box ? 'hidden'
        : box.x < 0 || box.y < 0 || box.x + box.width > viewport.width + 0.01 || box.y + box.height > viewport.height + 0.01 ? 'outside-viewport'
          : box.width < MIN_SIZE || box.height < MIN_SIZE ? 'too-small' : null);
      if (reason) {
        failed.push({ id: target ?? scenes[index].focusId, reason, selector: scenes[index].focus.selector });
        continue;
      }
      Object.assign(scenes[index].focus, { x: box.x, y: box.y, width: box.width, height: box.height });
    }
    if (failed.length) {
      throw new Error(`layout_violation: Generated Tour focus is hidden or outside the viewport: ${failed.map(({ selector, reason }) => `${selector} (${reason})`).join(', ')}`);
    }
    // Presenter zone: a tile shown with Chibi keeps the band y >= 1536 clear, and Chibi points at the
    // measured box of its target. A target that is hidden, outside the tile or too small makes the
    // pose fall back to neutral with no arrow.
    const band = [];
    for (const scene of scenes) {
      if (!scene.chibi || !scene.tileId) continue;
      const tile = await auditPage(page, { chibi: true, root: `#${scene.tileId}`, width: 1080, height: 1920 });
      band.push(...tile.violations.filter(({ reason }) => reason === 'overlaps-presenter-band').map((entry) => ({ ...entry, tile: scene.tileId })));
      const targetId = scene.chibi.highlight?.targetId;
      if (!targetId) continue;
      const box = tile.boxes[targetId];
      const unusable = !box || tile.violations.some(({ id, reason }) => id === targetId && reason !== 'overlaps-presenter-band');
      scene.chibi = unusable ? { pose: 'neutral' } : { ...scene.chibi, box };
    }
    if (band.length) {
      throw new Error(`layout_violation: Tour content reaches into the presenter band: ${[...new Set(band.map(({ tile, id }) => `${tile}/${id}`))].join(', ')}`);
    }
    return audit;
  } finally {
    await page.close();
  }
}
