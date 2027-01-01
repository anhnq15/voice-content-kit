import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveExecutable } from '../src/adapters/process.mjs';
import {
  SPOKEN_VERSION_PROMPT_GUIDANCE,
  normalizeSpeechText,
} from '../src/services/media/speech-normalize.mjs';
import { buildVoice } from '../src/services/media/voice.mjs';
import { buildFrameNarrativeReviewPrompt } from '../src/services/media/frame-ai.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('normalizeSpeechText converts dotted versions, version ranges, slash versions, and removes internal hyphens', () => {
  assert.equal(
    normalizeSpeechText('Lỗi CVE-2026-162744 ảnh hưởng 2.13.0, v2.23.1-rc.1 và bản GHSA-vc88-qfxp-vm28.'),
    'Lỗi CVE 2026, 1 6 2 7 4 4 ảnh hưởng 2 chấm 13 chấm 0, 2 chấm 23 chấm 1 RC 1 và bản GHSA vc88 qfxp vm28.',
  );

  assert.equal(
    normalizeSpeechText('Bản từ 6.0.0-8.4.3 nâng lên v8.4.4 hoặc 8.3.14-beta.2.'),
    'Bản từ 6 chấm 0 chấm 0 đến 8 chấm 4 chấm 3 nâng lên 8 chấm 4 chấm 4 hoặc 8 chấm 3 chấm 14 BETA 2.',
  );

  assert.equal(
    normalizeSpeechText('Phiên bản v2.13 và nhánh 8.3/8.4 hoặc 10/11/12 (2026/12/31).'),
    'Phiên bản 2 chấm 13 và nhánh 8.3 suyệt 8.4 hoặc 10 suyệt 11 suyệt 12 (2026 suyệt 12 suyệt 31).',
  );

  assert.equal(
    normalizeSpeechText('File get-all-webhooks-by-event-trigger.ts nằm ở server-only.'),
    'File get all webhooks by event trigger chấm ts nằm ở server only.',
  );
});

test('normalizeSpeechText preserves negative numbers, Vietnamese thousands, 2-part ratios, decimals, and URLs', () => {
  assert.equal(
    normalizeSpeechText('Điểm 8/10, chạy 24/7, khung 9/16, âm lượng -14 LUFS và CVSS 5.3.'),
    'Điểm 8/10, chạy 24/7, khung 9/16, âm lượng -14 LUFS và CVSS 5.3.',
  );

  assert.equal(
    normalizeSpeechText('Có 3.800 sao và 1.234.567 lượt tải.'),
    'Có 3.800 sao và 1.234.567 lượt tải.',
  );

  assert.equal(
    normalizeSpeechText('Xem tại https://example.com/2026/12/31 rồi thử lại.'),
    'Xem tại https://example.com/2026/12/31 rồi thử lại.',
  );
});

test('buildVoice sends normalized speech text to VieNeu while keeping original plan narration untouched', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-speech-norm-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fakeSpeech = `#!/usr/bin/env node
const { appendFileSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--check')) { console.log('fixture-engine'); process.exit(0); }
const jobs = readFileSync(args[args.indexOf('--test_list') + 1], 'utf8').trim().split('\\n').map((line) => JSON.parse(line));
appendFileSync(process.env.SPEECH_LOG, JSON.stringify(jobs.map((job) => job.text)) + '\\n');
for (const job of jobs) {
  const samples = 4800;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write('RIFF'); wav.writeUInt32LE(36 + samples * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(48000, 24); wav.writeUInt32LE(96000, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(10000 * Math.sin(i / 20)), 44 + i * 2);
  writeFileSync(join(args[args.indexOf('--res_dir') + 1], job.id + '.wav'), wav);
}
`;
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fakeSpeech, { mode: 0o700 });
  const log = join(root, 'speech.log');
  const work = join(root, 'work');
  await mkdir(work);
  const env = { ...process.env, SPEECH_LOG: log };
  const tools = { ffmpegBin: await resolveExecutable('ffmpeg', process.env) };
  const profile = {
    pythonBin, model: 'fixture', modelRevision: 'rev', engineVersion: 'fixture-engine',
    voice: { kind: 'model-default' }, tempo: 1,
  };
  const original = 'Kiểm tra CVE-2026-162744 trên bản 6.0.0-8.4.3 ngay.';
  const plan = { scenes: [{ id: 's1', narration: original }] };

  await buildVoice({ plan, fps: 30, profile, tools, work, env });

  assert.equal(plan.scenes[0].narration, original);
  const sent = JSON.parse((await readFile(log, 'utf8')).trim());
  assert.deepEqual(sent, ['Kiểm tra CVE 2026, 1 6 2 7 4 4 trên bản 6 chấm 0 chấm 0 đến 8 chấm 4 chấm 3 ngay.']);
});

test('narration prompts include spoken version and on-screen summary guidance', async () => {
  assert.match(SPOKEN_VERSION_PROMPT_GUIDANCE, /gạch nối/);
  assert.match(SPOKEN_VERSION_PROMPT_GUIDANCE, /trên màn hình/);
  assert.match(SPOKEN_VERSION_PROMPT_GUIDANCE, /suyệt/);

  const reviewPrompt = buildFrameNarrativeReviewPrompt({
    config: { frames: [{ id: 'intro', role: 'hook', narration: 'Kiểm tra bản 2.13.0.' }] },
    inputText: 'Documenso 2.13.0',
  });
  assert.ok(reviewPrompt.includes('QUY TẮC ĐỌC VERSION VÀ MÃ KỸ THUẬT TRONG NARRATION'));

  for (const rel of [
    'templates/slide-mixed-a/script-prompt.md',
    'templates/editorial-vertical/script-prompt.md',
    'templates/html-tour-generated/camera-prompt.md',
    'templates/repo-tour/camera-prompt.md',
    'templates/frame-ai/input-to-frames.md',
    'templates/repo-frame/input-to-frames.md',
  ]) {
    const content = await readFile(join(ROOT, rel), 'utf8');
    assert.match(content, /trên màn hình/, `${rel} should guide summarizing many versions on screen`);
    assert.match(content, /suyệt/, `${rel} should mention slash version reading`);
    assert.doesNotMatch(content, /KHÔNG cắt, KHÔNG rút gọn/, `${rel} should not force reciting every version`);
  }
});
