// Render a generated HTML Tour end to end through the CLI with a fake Gateway
// and a fake VieNeu runtime, so a test controls the page, the camera plan and
// the exact length of every scene.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { ENV_LOCK_FILE, ENV_LOCK_STATE_DIR } from '../../src/app/index.mjs';
import { validate } from '../../src/contracts/index.mjs';

const cli = fileURLToPath(new URL('../../src/app/cli.mjs', import.meta.url));
const templatesDir = fileURLToPath(new URL('../../templates/', import.meta.url));

// Writes one 48 kHz WAV per job with the length given in TOUR_SCENE_SECONDS (by scene id).
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-tour-render-fixture');
} else {
  const seconds = JSON.parse(process.env.TOUR_SCENE_SECONDS);
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  for (const { id } of jobs) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', String(seconds[id] ?? 1), '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

async function fakeGateway(t, { html, plan }) {
  const prompts = [];
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/catalog') {
      res.end(JSON.stringify({ entries: [{ workspace_id: 'tour-render', provider: 'codex', status: 'ready' }] }));
      return;
    }
    let body = '';
    for await (const chunk of req) body += chunk;
    const prompt = JSON.parse(body).prompt ?? body;
    prompts.push(prompt);
    const text = /Page phase|TARGET THEME/u.test(prompt) ? JSON.stringify({ html }) : JSON.stringify(plan);
    res.end(JSON.stringify({ run_id: `tour-render-${prompts.length}`, provider: 'codex', text }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return { url: `http://127.0.0.1:${server.address().port}`, prompts };
}

/**
 * Frame windows of 150 frames at 30 fps line up with scenes of these lengths:
 * the kit timeline adds a 15-frame intro, 6-frame gaps and a 15-frame outro.
 */
export function evenSceneSeconds(ids, { fps = 30, sceneFrames = 150 } = {}) {
  return Object.fromEntries(ids.map((id, index) => {
    const frames = sceneFrames - (index === 0 ? 15 : 0) - (index === ids.length - 1 ? 15 : 6);
    return [id, frames / fps];
  }));
}

/**
 * Run `contentkit run` on a copy of html-tour-generated. Options:
 *   html, plan     what the fake Gateway answers for the page and camera phases
 *   sceneSeconds   { [sceneId]: seconds } of narration audio
 *   theme          tourTheme of the copied pack
 *   template       built-in template to copy (html-tour-generated or repo-tour)
 *   snapshot       source snapshot to run from instead of --text
 *   manifest       function(yamlText) → yamlText to adjust the pack
 *   args           extra CLI arguments
 * Resolves with { output, state, root, prompts }.
 */
export async function renderGeneratedTour(t, {
  html, plan, sceneSeconds, theme = 'repo', manifest = (text) => text, args = [], template = 'html-tour-generated', snapshot, setup,
}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-tour-render-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, 'pack');
  await cp(join(templatesDir, template), pack, { recursive: true });
  if (snapshot) {
    await mkdir(join(root, 'data', 'snapshots'), { recursive: true });
    await writeFile(join(root, 'data', 'snapshots', `${snapshot.snapshotId}.json`), JSON.stringify(snapshot));
  }
  const yamlFile = join(pack, 'template.yaml');
  // A fixed theme: no round-robin over tourThemes.
  await writeFile(yamlFile, manifest((await readFile(yamlFile, 'utf8')).replace(/^tourTheme: .*$/mu, `tourTheme: ${theme}`)
    .replace(/^tourThemes: .*\n/mu, '')));
  await setup?.(pack, root);
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fakeSpeech, { mode: 0o700 });
  const gateway = await fakeGateway(t, { html, plan });
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: gateway.url, provider: 'codex', workspaceId: 'tour-render',
    } } },
    captions: { mode: 'segment', language: 'vi' },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin, model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const env = {
    ...process.env, TOUR_SCENE_SECONDS: JSON.stringify(sceneSeconds),
    [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
  };
  const source = snapshot ? ['--snapshot-id', snapshot.snapshotId] : ['--text', 'Nguồn kiểm thử'];
  const child = spawn(process.execPath, [cli, 'run', '--template-path', 'pack', ...source, ...args, '--json'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.ok(stdout.trim(), stderr);
  const output = validate('command-result/v1', JSON.parse(stdout));
  const result = { code, output, stderr, root, prompts: gateway.prompts };
  if (code !== 0) return result;
  const state = JSON.parse(await readFile(join(root, 'data/runs', output.data.runId, 'run.json'), 'utf8'));
  return { ...result, state, video: state.video.output };
}
