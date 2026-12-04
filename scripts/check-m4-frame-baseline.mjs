import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = resolve(root, process.env.M0_VIDEO_BASELINE ?? '../create-video-from-md/my-ai-news-video');
const dir = await realpath(await mkdtemp(join(tmpdir(), 'contentkit-m4-frame-reference-')));
const env = { ...process.env, TMPDIR: dir, npm_config_offline: 'true' };
try {
  await Promise.all(['src', 'src/data', 'public', 'templates/frame'].map((path) => mkdir(join(dir, path), { recursive: true })));
  for (const path of ['node_modules', 'src/voice', 'templates/frame/frame-ads-chibi']) {
    await symlink(join(baseline, path), join(dir, path), 'dir');
  }
  const source = await readFile(join(baseline, 'render-frame.mjs'), 'utf8');
  const contextOptions = 'context = await browser.newContext({';
  assert.equal(source.split(contextOptions).length, 2, 'Frame renderer context changed since baseline');
  // The shadow checkout differs only by Playwright offline mode and fixture assets.
  await writeFile(join(dir, 'render-frame.mjs'), source.replace(contextOptions, contextOptions + '\n        offline: true,'));
  await mkdir(join(dir, 'templates/frame/m0-domain-card'));
  await copyFile(join(root, 'fixtures/m0/frame/template.json'), join(dir, 'templates/frame/m0-domain-card/template.json'));
  await writeFile(join(dir, 'src/data/branding.json'), JSON.stringify({ label: '@fixture' }));
  await writeFile(join(dir, 'src/data/background-music.json'), JSON.stringify({
    tracks: [{ id: 'm4-music', title: 'Fixture mix', author: 'Fixture', path: 'music.wav', moods: ['technology'] }],
  }));
  const ffmpeg = (...args) => run('ffmpeg', ['-v', 'error', ...args]);
  await ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=220:sample_rate=48000:duration=1', join(dir, 'public/music.wav'));
  await ffmpeg('-f', 'lavfi', '-i', 'color=c=green:s=720x1280:d=1:r=30',
    '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000:duration=1', '-c:v', 'libx264', '-c:a', 'aac',
    join(dir, 'public/end-video.mp4'));
  const html = await readFile(join(root, 'fixtures/m0/frame/index.html'), 'utf8');
  const output = {};
  for (const [name, template] of [['ordinary', 'm0-domain-card'], ['special', 'frame-ads-chibi']]) {
    const slug = 'frame/2026/12/04/' + name;
    const leaf = join(dir, 'public/contents', slug);
    await mkdir(join(leaf, 'frames'), { recursive: true });
    const frames = [{ id: 'first' }, { id: 'second' }];
    await writeFile(join(leaf, 'frame.config.json'), JSON.stringify({ title: 'Fixture', template, frames }));
    await writeFile(join(leaf, 'audio.frame.slides.json'), JSON.stringify({ totalMs: 3000,
      slides: [{ id: 'first', startMs: 0 }, { id: 'second', startMs: 1500 }] }));
    await writeFile(join(leaf, 'audio.frame.json'), JSON.stringify([{ text: 'Ví dụ', startMs: 400, endMs: 1000 }]));
    await writeFile(join(leaf, 'frames/first.html'), html);
    await writeFile(join(leaf, 'frames/second.html'), html.replace('#163453', '#a31f34'));
    await ffmpeg('-f', 'lavfi', '-i', 'sine=frequency=500:sample_rate=48000:duration=3', join(leaf, 'audio.frame.wav'));
    await run(process.execPath, ['render-frame.mjs', slug, '--resolution', '720p'], { cwd: dir, env, timeout: 120_000 });
    const mp4 = join(dir, 'out', name + '-vi-frame.mp4');
    const { stdout } = await run('ffprobe', ['-v', 'error', '-of', 'json', '-show_streams', mp4]);
    const { streams } = JSON.parse(stdout);
    assert.equal(streams.length, 2);
    const video = streams.find(({ codec_type }) => codec_type === 'video');
    const audio = streams.find(({ codec_type }) => codec_type === 'audio');
    assert.equal(video.codec_name, 'h264');
    assert.equal(audio.codec_name, 'aac');
    assert.equal(video.width, 720);
    assert.equal(video.height, 1280);
    assert.equal(Math.round(Number(video.duration)), name === 'ordinary' ? 4 : 3);
    const colors = [];
    for (const second of [0.3, 1.8]) {
      const { stdout: pixel } = await run('ffmpeg', ['-v', 'error', '-ss', String(second), '-i', mp4,
        '-vf', 'crop=2:2:0:0,scale=1:1,format=rgb24', '-frames:v', '1', '-f', 'rawvideo', '-'], { encoding: 'buffer' });
      colors.push([...pixel]);
    }
    assert.notDeepEqual(colors[0], colors[1]);
    output[name] = { videoSeconds: Number(video.duration), audioSeconds: Number(audio.duration), colors };
  }
  console.log(JSON.stringify(output, null, 2));
} finally {
  await rm(dir, { recursive: true, force: true });
}
