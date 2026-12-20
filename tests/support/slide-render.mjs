// Render a slide plan end to end through `contentkit render --plan` with a fake
// VieNeu runtime, so a test controls the plan and the exact length of every scene.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { ENV_LOCK_FILE, ENV_LOCK_STATE_DIR } from '../../src/app/index.mjs';
import { validate } from '../../src/contracts/index.mjs';

const cli = fileURLToPath(new URL('../../src/app/cli.mjs', import.meta.url));
const templatesDir = fileURLToPath(new URL('../../templates/', import.meta.url));

// Writes one 48 kHz WAV per job with the length given in SLIDE_SCENE_SECONDS (by scene id).
const fakeSpeech = `#!/usr/bin/env node
const { readFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => args[args.indexOf(flag) + 1];
if (args.includes('--check')) {
  console.log('vieneu-slide-render-fixture');
} else {
  const seconds = JSON.parse(process.env.SLIDE_SCENE_SECONDS);
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  for (const { id } of jobs) {
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
      '-t', String(seconds[id] ?? 1), '-ar', '48000', '-ac', '1', join(value('--res_dir'), id + '.wav')]);
  }
}
`;

/**
 * Render `plan` with a copy of a built-in template. Options:
 *   plan           kit slide-plan/v1
 *   sceneSeconds   { [sceneId]: seconds } of narration audio
 *   template       built-in template to copy (default repo-card)
 *   manifest       function(yamlText) → yamlText to adjust the pack
 *   setup          async (pack, root) before the run
 *   args           extra CLI arguments
 *   env            extra environment variables
 * Resolves with { code, output, stderr, root, state, video }.
 */
export async function renderSlidePlan(t, { plan, sceneSeconds, template = 'repo-card', manifest = (text) => text, setup, args = [], env: extraEnv = {} }) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-slide-render-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, 'pack');
  await cp(join(templatesDir, template), pack, { recursive: true });
  const yamlFile = join(pack, 'template.yaml');
  await writeFile(yamlFile, manifest(await readFile(yamlFile, 'utf8')));
  await setup?.(pack, root);
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fakeSpeech, { mode: 0o700 });
  await writeFile(join(root, 'plan.json'), JSON.stringify(plan));
  await writeFile(join(root, 'contentkit.yaml'), stringify({
    schemaVersion: 1,
    ai: { active: 'wrapper', profiles: { wrapper: {
      transport: 'ai-cli-wrapper', baseUrl: 'http://127.0.0.1:9/', provider: 'codex', workspaceId: 'slide-render',
    } } },
    captions: { mode: 'segment', language: 'vi' },
    tts: { defaultProfileByLanguage: { vi: 'fixture' }, profiles: { fixture: {
      engine: 'vieneu', language: 'vi', pythonBin, model: 'pnnbao-ump/VieNeu-TTS-v3-Turbo',
      voice: { kind: 'model-default' }, tempo: 1,
    } } },
  }));
  const env = {
    ...process.env, ...extraEnv, SLIDE_SCENE_SECONDS: JSON.stringify(sceneSeconds),
    [ENV_LOCK_FILE]: join(root, 'host.lock'), [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
  };
  const child = spawn(process.execPath, [cli, 'render', '--plan', 'plan.json', '--template-path', 'pack', ...args, '--json'], {
    cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
  const [code] = await once(child, 'close');
  assert.ok(stdout.trim(), stderr);
  const output = validate('command-result/v1', JSON.parse(stdout));
  const result = { code, output, stderr, root };
  if (code !== 0) return result;
  const runId = output.data.runId ?? output.data.id;
  const state = JSON.parse(await readFile(join(root, 'data/runs', runId, 'run.json'), 'utf8'));
  return { ...result, state, video: state.video.output };
}
