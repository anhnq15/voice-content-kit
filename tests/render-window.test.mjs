// Full Chrome dropped captions and logos below its real window on some frames. The worker opens the
// browser with a window that covers the video (windowFlags in runtime/render.mjs).
// Only a full Chrome shows the fault: with chrome-headless-shell the pixel part cannot fail.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { findBrowser } from '../src/services/media/settings.mjs';
import { renderSlidePlan } from './support/slide-render.mjs';

const macChrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
// RENDER_WINDOW_BROWSER checks one browser, for example the one in tools.browserBin of a host.
const browserUnderTest = () => process.env.RENDER_WINDOW_BROWSER
  || access(macChrome).then(() => macChrome, () => findBrowser(process.env));

const PAGE = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><style>body{margin:0;width:1080px;height:1920px;background:#fff}</style></head>
<body><h1 id="t" style="margin:0;position:absolute;left:100px;top:200px;color:#fff">Trang</h1><script>const tl=gsap.timeline({paused:true});tl.to('#t',{opacity:1,duration:0.2});
window.__timelines=window.__timelines||{};window.__timelines.main=tl;window.__hvPlayAll=()=>tl.play(0);</script></body></html>`;
const ids = ['s1', 's2'];
const plan = {
  title: 'Cửa sổ', narrativeContractVersion: 1, selectedHook: 'a',
  hookVariants: [{ id: 'a', text: 'Một' }, { id: 'b', text: 'Hai' }, { id: 'c', text: 'Ba' }],
  musicMood: 'technology', sourceCoverage: [{ topic: 'Cửa sổ', frameIds: ids }],
  frames: ids.map((id, index) => ({
    id, role: index ? 'takeaway' : 'hook', layout: 'hero', motion: 'calm', transition: 'cut', captionStyle: 'kinetic',
    safeZoneProfile: 'universal-short', narration: 'Chữ nằm đúng chỗ.', brief: 'Trang trắng.',
  })),
  tiktokMetadata: { title: 'Cửa sổ', hashtags: ['kit'], description: 'Cửa sổ' },
  pages: Object.fromEntries(ids.map((id) => [id, PAGE])),
};

const [WIDTH, HEIGHT] = [270, 480]; // a quarter of 1080x1920
async function grayFrames(video) {
  const { stdout } = await promisify(execFile)('ffmpeg', ['-nostdin', '-v', 'error', '-i', video, '-vf', `scale=${WIDTH}:${HEIGHT}:flags=area`,
    '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { encoding: 'buffer', maxBuffer: 256 * 1024 * 1024 });
  return Array.from({ length: stdout.length / (WIDTH * HEIGHT) }, (_, index) => stdout.subarray(index * WIDTH * HEIGHT, (index + 1) * WIDTH * HEIGHT));
}
/** Share of the pixels in a box (in video pixels) that are not page white. */
function inked(frame, { x, y, width, height }) {
  let count = 0;
  let total = 0;
  for (let row = Math.ceil(y / 4); row < Math.floor((y + height) / 4); row += 1) {
    for (let column = Math.ceil(x / 4); column < Math.floor((x + width) / 4); column += 1) {
      total += 1;
      if (frame[row * WIDTH + column] < 225) count += 1;
    }
  }
  return count / total;
}

test('every frame keeps the caption and the logo, in a browser window that covers the video', { timeout: 300_000 }, async (t) => {
  const bin = await mkdtemp(join(tmpdir(), 'contentkit-render-window-'));
  t.after(() => rm(bin, { recursive: true, force: true }));
  const argvFile = join(bin, 'argv');
  await writeFile(join(bin, 'chromium'), `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$WINDOW_ARGV"
exec "$WINDOW_BROWSER" "$@"
`, { mode: 0o700 });
  const probe = join(bin, 'probe.jsonl');
  const { code, output, stderr, video } = await renderSlidePlan(t, {
    plan, template: 'frame-ai', sceneSeconds: { s1: 1, s2: 1 }, args: ['--chibi', 'false'],
    env: {
      PATH: `${bin}${delimiter}${process.env.PATH}`, WINDOW_ARGV: argvFile, WINDOW_BROWSER: await browserUnderTest(),
      CONTENTKIT_RENDER_PROBE: probe, CONTENTKIT_RENDER_CONCURRENCY: '4',
    },
  });
  assert.equal(code, 0, JSON.stringify(output) + stderr);

  const frames = await grayFrames(video);
  const captions = new Map((await readFile(probe, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    .filter(({ caption }) => caption).map(({ frame, caption }) => [frame, caption]));
  assert.ok(captions.size > 40, `${captions.size} frames with a caption`);
  // The end card follows the last caption.
  const lost = frames.slice(0, Math.max(...captions.keys()) + 1).flatMap((frame, index) => [
    ...(inked(frame, { x: 885, y: 1725, width: 90, height: 90 }) > 0.5 ? [] : [`${index} logo`]),
    ...(!captions.has(index) || inked(frame, captions.get(index)) > 0.5 ? [] : [`${index} caption`]),
  ]);
  assert.deepEqual(lost, [], 'frames that lost a layer');

  const size = /^--window-size=(\d+),(\d+)$/mu.exec(await readFile(argvFile, 'utf8'));
  // Chrome's toolbar takes about 200 px of the window.
  assert.ok(size && Number(size[1]) >= 1080 && Number(size[2]) >= 1920 + 200, `window size: ${size?.[0]}`);
});
