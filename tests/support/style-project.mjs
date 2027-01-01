// A project for videos in a visual style, run in this process: a fake voice, a fake Gateway, built-in templates
// at a chosen size and any folder of styles.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createApp, ENV_LOCK_FILE, ENV_LOCK_STATE_DIR, loadConfig } from '../../src/app/index.mjs';
import { findBrowser } from '../../src/services/media/settings.mjs';
import { builtInStyles } from '../../src/services/visual-styles.mjs';

const templatesDir = fileURLToPath(new URL('../../templates/', import.meta.url));
const cliFile = fileURLToPath(new URL('../../src/app/cli.mjs', import.meta.url));
const exists = (path) => access(path).then(() => true, () => false);

// One WAV per scene: `[SEC=2.5]` in the narration sets its length, one second otherwise.
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) console.log('vieneu-style-fixture');
else for (const line of readFileSync(value('--test_list'), 'utf8').trim().split('\\n')) {
  const { id, text } = JSON.parse(line);
  const seconds = /\\[SEC=([0-9.]+)\\]/.exec(text.replace(/[a-j](?=[a-j.]*\\])/g, (letter) => 'abcdefghij'.indexOf(letter)))?.[1] ?? '1';
  execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', seconds, '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
}
`;

/**
 * Options:
 *   stylesDir  folder of visual styles (default: those of the kit)
 *   browser    browser to render with (default: the one the kit finds)
 *   size       { width, height, fps } of every template
 *   answer     (prompt) => text of the fake Gateway
 * `t.after` removes the project. `state.answer` can be replaced; `state.prompts` holds every prompt.
 */
export async function styleProject(t, { stylesDir = builtInStyles, browser, size = { width: 540, height: 960, fps: 10 }, answer = () => '{}' } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'contentkit-style-project-')));
  const state = { answer, prompts: [] };
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.url === '/v1/catalog') return res.end(JSON.stringify({ entries: [{ workspace_id: 'style', provider: 'codex', status: 'ready' }] }));
    if (!body) return res.end(JSON.stringify({ max_parallel: 1 }));
    const { prompt } = JSON.parse(body);
    state.prompts.push(prompt);
    return res.end(JSON.stringify({ run_id: `style-${state.prompts.length}`, provider: 'codex', text: await state.answer(prompt) }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
    await rm(root, { recursive: true, force: true });
  });
  await writeFile(join(root, 'voice.cjs'), fakeSpeech, { mode: 0o700 });
  // Without partial raster the same page gives the same pixels every time.
  const browserBin = join(root, 'browser.sh');
  await writeFile(browserBin, `#!/bin/sh\nexec '${browser ?? await findBrowser(process.env)}' --disable-partial-raster "$@"\n`, { mode: 0o700 });
  const configFile = join(root, 'contentkit.yaml');
  await writeFile(configFile, stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: `http://127.0.0.1:${server.address().port}`, provider: 'codex', workspaceId: 'style', stream: false,
    } } },
    captions: { mode: 'segment', language: 'vi' }, tools: { browserBin },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin: join(root, 'voice.cjs'), model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const probe = join(root, 'probe.jsonl');
  const env = { ...process.env, [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state') };
  const app = createApp(await loadConfig(configFile, { cwd: root, env: { ...env, CONTENTKIT_RENDER_PROBE: probe } }), { stylesDir });
  return {
    root, state, app, runDir: (id) => join(root, 'data/runs', id),
    /** A copy of a built-in template with one Tour theme, as an input of `app`. */
    async pack(id) {
      const path = join(root, 'packs', id);
      if (!await exists(path)) {
        await cp(join(templatesDir, id), path, { recursive: true });
        const yaml = join(path, 'template.yaml');
        await writeFile(yaml, (await readFile(yaml, 'utf8')).replace(/^tourThemes: .*\n/mu, '').replace(/\bwidth: \d+/u, `width: ${size.width}`)
          .replace(/\bheight: \d+/u, `height: ${size.height}`).replace(/\bfps: \d+/u, `fps: ${size.fps}`));
      }
      return { templatePath: path };
    },
    /** What the render probe wrote since the last call: one entry per drawn frame. */
    async probed() {
      const text = await readFile(probe, 'utf8').catch(() => '');
      await rm(probe, { force: true });
      return text.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)).filter(({ slides }) => slides);
    },
    async cli(...args) {
      const child = spawn(process.execPath, [cliFile, ...args, '--json'], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] });
      let stdout = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
      const [code] = await once(child, 'close');
      return { code, output: JSON.parse(stdout) };
    },
  };
}
