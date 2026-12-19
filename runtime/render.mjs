import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [action, bundleDir, inputFile, outputLocation, browserExecutable] = process.argv.slice(2);
if (action === 'bundle') {
  const { bundle } = await import('@remotion/bundler');
  const composition = inputFile ?? 'editorial-slides';
  if (!['editorial-slides', 'html-tour', 'frame', 'ads-video'].includes(composition)) throw new Error('Unknown composition');
  const entryPoint = fileURLToPath(new URL(`./${composition}.jsx`, import.meta.url));
  const slideLayouts = fileURLToPath(new URL('./slide-layouts.jsx', import.meta.url));
  await bundle({
    entryPoint, outDir: bundleDir, enableCaching: false, publicDir: null,
    webpackOverride(config) {
      for (const rule of config.module.rules) {
        if (rule?.test instanceof RegExp && rule.test.test(entryPoint) && rule.exclude instanceof RegExp) {
          const excluded = rule.exclude;
          // A global npm install puts this first-party JSX under node_modules.
          rule.exclude = (file) => file !== entryPoint && file !== slideLayouts && excluded.test(file);
        }
      }
      return config;
    },
  });
} else if (action === 'render') {
  const { makeCancelSignal, openBrowser, selectComposition, renderMedia } = await import('@remotion/renderer');
  const inputProps = JSON.parse(await readFile(inputFile, 'utf8'));
  const options = { serveUrl: bundleDir, inputProps, browserExecutable };
  const { cancelSignal, cancel } = makeCancelSignal();
  process.on('SIGTERM', cancel);
  let browser;
  try {
    if (inputProps.generatedTour) {
      browser = await openBrowser('chrome', { browserExecutable });
      options.puppeteerInstance = browser;
      await measureTourFocus(browser, bundleDir, inputProps.scenes);
    }
    const composition = await selectComposition({ ...options, id: inputProps.renderer.composition });
    await renderMedia({ ...options, composition, outputLocation, cancelSignal, codec: 'h264',
      x264Preset: 'veryfast', pixelFormat: 'yuv420p', muted: true, concurrency: 1, logLevel: 'error' });
  } finally {
    process.removeListener('SIGTERM', cancel);
    await browser?.close({ silent: true });
  }
} else {
  throw new Error('Expected bundle or render');
}

async function measureTourFocus(browser, bundleDir, scenes) {
  const page = await browser.newPage({
    context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
  });
  try {
    const { viewport, page: id } = scenes[0];
    await page.setViewport({ ...viewport, deviceScaleFactor: 1 });
    await page.goto({ url: pathToFileURL(join(bundleDir, 'public', 'kit-tour', `${id}.html`)).href, timeout: 10000 });
    const boxes = await page.evaluate(async (ids) => {
      await document.fonts.ready;
      for (const node of document.querySelectorAll('[data-contentkit-focus]')) {
        node.removeAttribute('data-contentkit-hidden');
      }
      return ids.map((id) => {
        const node = Array.from(document.querySelectorAll('[data-contentkit-focus]'))
          .find((element) => element.dataset.contentkitFocus === id);
        if (!node || node.checkVisibility?.({ checkOpacity: true, checkVisibilityCSS: true }) === false) return null;
        const { x, y, width, height } = node.getBoundingClientRect();
        return { x, y, width, height };
      });
    }, scenes.map(({ focusId }) => focusId));
    for (const [index, box] of boxes.entries()) {
      if (!box || box.width < 12 || box.height < 12 || box.x < 0 || box.y < 0
        || box.x + box.width > viewport.width + 0.01 || box.y + box.height > viewport.height + 0.01) {
        throw new Error(`Generated Tour focus is hidden or outside the viewport: ${scenes[index].focus.selector}`);
      }
      Object.assign(scenes[index].focus, box);
    }
  } finally {
    await page.close();
  }
}
