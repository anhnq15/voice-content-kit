// Screenshot a 1080x1920 page at given times in headless Chrome.
// Shared by the Frame library golden capture (legacy pack previews) and the
// Frame library test (kit pages), so both sides go through the same browser.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { openBrowser } from '@remotion/renderer';
import { findBrowser } from '../../src/services/media/settings.mjs';
import { FRAME_HEIGHT, FRAME_WIDTH } from './visual.mjs';

export async function launchBrowser(env = process.env) {
  return openBrowser('chrome', { browserExecutable: await findBrowser(env) });
}

/**
 * Open `url` at 1080x1920 and, for every time in `seconds`, run
 * `seek(seconds)` inside the page (it may return a promise), wait two
 * animation frames and save a PNG to `<outDir>/<name(seconds, index)>`.
 * `prepare` runs once inside the page after load (e.g. wait for fonts).
 */
export async function capturePage(browser, url, seconds, outDir, { seek, prepare, name = (_s, i) => `shot-${i}.png`, timeout = 30000 }) {
  const page = await browser.newPage({
    context: () => null, logLevel: 'error', indent: false, pageIndex: 0, onBrowserLog: null, onLog: () => {},
  });
  try {
    // Shoot the motion design, not the reduced-motion fallback a host with "Reduce motion" on would get.
    await page._client().send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    await page.setViewport({ width: FRAME_WIDTH, height: FRAME_HEIGHT, deviceScaleFactor: 1 });
    await page.goto({ url, timeout });
    if (prepare) await page.evaluate(prepare);
    const files = [];
    for (const [index, time] of seconds.entries()) {
      await page.evaluate(seek, time);
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      const { value: { data } } = await page._client().send('Page.captureScreenshot', {
        format: 'png', clip: { x: 0, y: 0, width: FRAME_WIDTH, height: FRAME_HEIGHT, scale: 1 }, captureBeyondViewport: false,
      });
      const file = join(outDir, name(time, index));
      await writeFile(file, Buffer.from(data, 'base64'));
      files.push(file);
    }
    return files;
  } finally {
    await page.close();
  }
}

/** Seek a kit Frame library page through its own clock (runtime/frame-library-clock.js). */
export function kitClockSeek(seconds) {
  return new Promise((resolve, reject) => {
    const id = `capture-${seconds}-${Math.random()}`;
    const onMessage = ({ data }) => {
      if (data?.type !== 'contentkit.frame.ready' || data.id !== id) return;
      window.removeEventListener('message', onMessage);
      if (data.error) reject(new Error(data.error));
      else resolve();
    };
    window.addEventListener('message', onMessage);
    window.postMessage({ type: 'contentkit.frame.seek', id, seconds }, '*');
  });
}
