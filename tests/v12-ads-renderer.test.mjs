import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  ADS_DEFAULT_PROFILE_ID,
  ADS_VISUAL_TEMPLATES,
  acquireMediaHostLock,
  computeArtifactId,
  ENV_LOCK_FILE,
  ENV_LOCK_STATE_DIR,
  listCommittedManifests,
  mapLegacyAdsPlan,
  readLegacyContent,
  resolveTemplate,
  selectAdsVisualTemplate,
  validatePublishedArtifact,
} from '../src/app/index.mjs';
import { promptSchema, validate } from '../src/contracts/index.mjs';
import { baseline as voiceBaseline, findBrowser } from '../src/services/media/settings.mjs';
import { audioSamples } from '../src/services/media/voice.mjs';
import {
  adsSafeArea,
  adsTypography,
  adsVisualTheme,
  adsWindows,
  contrastRatio,
} from '../runtime/ads-layout.mjs';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const fixtureDir = fileURLToPath(new URL('../fixtures/v1/ads', import.meta.url));
const builtInAdsPack = fileURLToPath(new URL('../templates/ads-vertical', import.meta.url));
const cliPath = fileURLToPath(new URL('../src/app/cli.mjs', import.meta.url));
const fixturePlan = JSON.parse(await readFile(join(fixtureDir, 'plan.json'), 'utf8'));
const fixtureLegacy = JSON.parse(await readFile(join(fixtureDir, 'legacy-ads.json'), 'utf8'));
const fixtureBaseline = JSON.parse(await readFile(join(fixtureDir, 'baseline.json'), 'utf8'));

const fixtureSpeech = `#!/usr/bin/env node
const { readFileSync, appendFileSync } = require('node:fs');
const { execFileSync } = require('node:child_process');
const { join } = require('node:path');
const args = process.argv.slice(3);
const value = (flag) => {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
};
if (args.includes('--check')) {
  console.log('vieneu-ads-fixture/' + (value('--revision') || 'none').slice(0, 12));
} else {
  const jobs = readFileSync(value('--test_list'), 'utf8').trim().split('\\n').map(JSON.parse);
  const voice = value('--voice') || null;
  const refAudio = jobs[0]?.ref_audio || null;
  const entry = {
    mode: refAudio ? 'reference' : (voice ? 'preset' : 'model-default'),
    voice,
    hasRef: Boolean(refAudio),
    model: value('--model'),
    revision: value('--revision'),
    offline: process.env.HF_HUB_OFFLINE || null,
    jobs: jobs.map((j) => j.id),
  };
  if (process.env.ADS_VOICE_LOG) {
    appendFileSync(process.env.ADS_VOICE_LOG, JSON.stringify(entry) + '\\n');
  }
  for (const [index, { id }] of jobs.entries()) {
    const dur = index === 3 ? '0.65' : '0.40';
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
      'sine=frequency=' + (420 + 110 * index) + ':sample_rate=24000',
      '-t', dur, join(value('--res_dir'), id + '.wav')]);
  }
}
`;

const shQuote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const jsonFile = async (file) => JSON.parse(await readFile(file, 'utf8'));
const sha256File = async (file) => createHash('sha256').update(await readFile(file)).digest('hex');

async function captureFrame(videoPath, frame, { width = 360, height = 640 } = {}) {
  const { stdout } = await exec('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', videoPath,
    '-vf', `select=eq(n\\,${frame})`,
    '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-c:v', 'rawvideo', '-threads', '1', '-',
  ], { encoding: 'buffer', maxBuffer: width * height * 3 + 8192 });
  assert.equal(stdout.length, width * height * 3);
  return stdout;
}

function rgbAt(frame, x, y, width = 360) {
  const start = (y * width + x) * 3;
  return Array.from(frame.subarray(start, start + 3));
}

function closeRgb(observed, expected, tolerance = 16) {
  assert.ok(
    observed.every((channel, index) => Math.abs(channel - expected[index]) <= tolerance),
    `expected RGB near ${JSON.stringify(expected)} (tol ${tolerance}), got ${JSON.stringify(observed)}`,
  );
}

async function createAdsProject(t, {
  gateway,
  browser,
  cli = cliPath,
  extraProfiles = {},
  defaultProfile = 'narration-ref',
  defaultModeProfile,
  missingRefForDefault = true,
  extraEnv = {},
} = {}) {
  const root = await mkdtemp(join(tmpdir(), 'contentkit-ads-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const pack = join(root, 'pack');
  await cp(fixtureDir, pack, { recursive: true });
  const pythonBin = join(root, 'voice.cjs');
  await writeFile(pythonBin, fixtureSpeech, { mode: 0o700 });
  const audit = join(root, 'voice-audit.jsonl');
  const env = {
    ...process.env,
    ADS_VOICE_LOG: audit,
    [ENV_LOCK_FILE]: join(root, 'host.lock'),
    [ENV_LOCK_STATE_DIR]: join(root, 'lock-state'),
    ...extraEnv,
  };

  const profiles = {
    'narration-ref': {
      engine: 'vieneu',
      language: 'vi',
      pythonBin,
      model: voiceBaseline.model,
      voice: missingRefForDefault
        ? { kind: 'reference', audioPath: './voices/absent-ref.wav' }
        : { kind: 'model-default' },
    },
    'promo-preset': {
      engine: 'vieneu',
      language: 'vi',
      pythonBin,
      model: voiceBaseline.model,
      voice: { kind: 'preset', name: 'Promo Voice' },
    },
    ...extraProfiles,
  };

  const configData = {
    schemaVersion: 1,
    ...(gateway && {
      ai: {
        active: 'wrapper',
        profiles: {
          wrapper: {
            transport: 'ai-cli-wrapper',
            baseUrl: gateway,
            provider: 'codex',
            workspaceId: 'ads-fixture',
          },
        },
      },
    }),
    ...(browser && { tools: { browserBin: browser } }),
    captions: { mode: 'segment', language: 'vi' },
    tts: {
      defaultProfileByLanguage: { vi: defaultProfile },
      ...(defaultModeProfile ? { defaultProfileByMode: { ads: defaultModeProfile } } : {}),
      profiles,
    },
  };
  const configPath = join(root, 'contentkit.yaml');
  await writeFile(configPath, stringify(configData));

  function start(args, { cliOverride } = {}) {
    const child = spawn(process.execPath, [cliOverride ?? cli, ...args, '--json'], {
      cwd: root,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    const result = once(child, 'close').then(([code]) => {
      assert.ok(stdout.trim(), stderr);
      const output = validate('command-result/v1', JSON.parse(stdout));
      return { code, output, stderr };
    });
    return { child, result };
  }

  return {
    root,
    pack,
    pythonBin,
    configPath,
    configData,
    start,
    audit,
    env,
    exports: join(root, 'exports'),
    runs: join(root, 'data/runs'),
  };
}

async function succeeded(result) {
  const { code, output, stderr } = await result;
  assert.equal(code, 0, JSON.stringify(output) + '\n' + stderr);
  assert.equal(output.ok, true);
  return output.data;
}

async function startMockGateway(t, responsePlan) {
  const server = createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/catalog') {
      res.end(JSON.stringify({ entries: [{ workspace_id: 'ads-fixture', provider: 'codex', status: 'ready' }] }));
    } else {
      for await (const chunk of req) assert.ok(chunk.length);
      res.end(JSON.stringify({ run_id: 'ads-gw-run', provider: 'codex', text: JSON.stringify(responsePlan) }));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

async function waitForMarker(path, result) {
  const finished = new AbortController();
  const exited = result.then(({ output, stderr }) => {
    throw new Error(`Render exited before Chromium start: ${JSON.stringify(output)}\n${stderr}`);
  }).finally(() => finished.abort());
  try {
    return await Promise.race([exited, (async () => {
      for (let i = 0; i < 800; i += 1) {
        try {
          const pid = (await readFile(path, 'utf8')).trim();
          if (pid) return pid;
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        await delay(50, undefined, { signal: finished.signal });
      }
      throw new Error('Timed out waiting for Chromium start');
    })()]);
  } finally {
    finished.abort();
  }
}

test('V12-A01: packaged offline Ads render without override selects ads-default, zero network fetches, ffprobe & cues match WAV', { timeout: 180_000 }, async (t) => {
  // 1. Pack release tarball and extract outside checkout (read-only install).
  const installWork = await mkdtemp(join(tmpdir(), 'contentkit-v12-pack-'));
  t.after(async () => {
    await exec('chmod', ['-R', 'u+w', installWork]).catch(() => {});
    await rm(installWork, { recursive: true, force: true });
  });
  const { stdout: packOut } = await exec(process.execPath, [join(repoRoot, 'scripts/pack-release.mjs'), installWork], { cwd: installWork });
  const [tarball] = JSON.parse(packOut);
  const installed = join(installWork, 'installed');
  await mkdir(installed, { recursive: true });
  await exec('tar', ['-xzf', join(installWork, tarball.filename), '--strip-components=1', '-C', installed], { cwd: installWork });
  await symlink(join(repoRoot, 'node_modules'), join(installed, 'node_modules'));
  await exec('chmod', ['-R', 'a-w', installed]);
  const installedCli = join(installed, 'src', 'app', 'cli.mjs');

  // 2. Trap proxy to verify ZERO outbound network fetches during offline render.
  const outboundRequests = [];
  const trapProxy = createServer((req, res) => {
    outboundRequests.push(`${req.method} ${req.url}`);
    res.writeHead(403).end('offline');
  });
  trapProxy.on('connect', (req, socket) => {
    outboundRequests.push(`CONNECT ${req.url}`);
    socket.destroy();
  });
  trapProxy.listen(0, '127.0.0.1');
  await once(trapProxy, 'listening');
  t.after(() => new Promise((resolve) => trapProxy.close(resolve)));
  const proxyUrl = `http://127.0.0.1:${trapProxy.address().port}`;

  // 3. Configure project where defaultProfileByLanguage.vi is narration-ref (missing ref file),
  //    and do NOT pass --voice-profile so Ads must select ads-default (model-default).
  const p = await createAdsProject(t, {
    cli: installedCli,
    missingRefForDefault: true,
    extraEnv: {
      HTTP_PROXY: proxyUrl,
      HTTPS_PROXY: proxyUrl,
      NO_PROXY: '127.0.0.1,localhost',
    },
  });

  // Verify doctor reports adsDefault ready even when narration-ref's reference WAV is absent.
  const doc = await succeeded(p.start(['doctor']).result);
  assert.equal(doc.capabilities.voice.adsDefault.profileId, ADS_DEFAULT_PROFILE_ID);
  assert.equal(doc.capabilities.voice.adsDefault.mode, 'model-default');
  assert.equal(doc.capabilities.voice.adsDefault.ready, true);

  // 4. Render offline from packed CLI without profile override.
  const run = await succeeded(p.start(['render', '--plan', 'pack/plan.json', '--template-path', 'pack']).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));

  // Assert ads-default selected & pinned in run manifest.
  assert.equal(state.video.settings.profile.profileId, ADS_DEFAULT_PROFILE_ID);
  assert.equal(state.video.settings.profile.voice.kind, 'model-default');
  assert.equal(state.video.settings.profile.model, voiceBaseline.model);
  assert.equal(state.video.settings.profile.modelRevision, voiceBaseline.revision);
  assert.equal(state.video.settings.renderer, 'ads-video');
  assert.equal(state.video.settings.outputSchema, 'ads-plan/v1');

  // Assert VieNeu ran offline in model-default mode.
  const voiceCalls = (await readFile(p.audit, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(voiceCalls.length, 1);
  assert.equal(voiceCalls[0].mode, 'model-default');
  assert.equal(voiceCalls[0].voice, null);
  assert.equal(voiceCalls[0].hasRef, false);
  assert.equal(voiceCalls[0].offline, '1');
  assert.equal(voiceCalls[0].revision, voiceBaseline.revision);

  // Assert ZERO outbound network calls during packaged offline render.
  assert.deepEqual(outboundRequests, []);

  // Assert ffprobe matches final WAV & timeline, and cues match final WAV.
  const { voice, captions } = state.video.checkpoints;
  const timing = await jsonFile(join(voice.dir, 'timing.json'));
  assert.equal(await audioSamples(join(voice.dir, 'audio.wav')), timing.totalSamples);

  const { stdout: probeOut } = await exec('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-of', 'json', state.video.output,
  ]);
  const probed = JSON.parse(probeOut);
  const vStream = probed.streams.find((s) => s.codec_type === 'video');
  const aStream = probed.streams.find((s) => s.codec_type === 'audio');
  assert.equal(probed.streams.length, 2);
  assert.equal(vStream.codec_name, 'h264');
  assert.equal(aStream.codec_name, 'aac');
  assert.equal(vStream.width, fixtureBaseline.width);
  assert.equal(vStream.height, fixtureBaseline.height);
  assert.equal(Number(vStream.nb_frames), timing.totalFrames);
  assert.equal(Number(aStream.sample_rate), fixtureBaseline.sampleRate);
  assert.ok(Math.abs(Number(vStream.duration) - Number(aStream.duration)) <= fixtureBaseline.audioSyncToleranceSeconds);

  const cueData = await jsonFile(join(captions.dir, 'captions.json'));
  assert.deepEqual(
    cueData.cues,
    timing.scenes.map((interval, idx) => ({ ...interval, text: fixturePlan.scenes[idx].narration })),
  );

  // Assert artifact-manifest/v1 and publish-meta/v1 integrity.
  const verified = await validatePublishedArtifact({ exportRoot: p.exports, manifestPath: state.video.manifestPath });
  assert.equal(verified.manifest.runId, run.runId);
  assert.equal(verified.manifest.templateId, 'ads-fixture');
  assert.equal(verified.publishMeta.title, fixturePlan.metadata.title);
});

test('V12-A02: layout fixture with text, images, long CTA, parity checkpoints, legacy adapter & workflow template selector', { timeout: 180_000 }, async (t) => {
  // 1. Verify built-in Ads pack & prompt schema are self-contained.
  const builtIn = await resolveTemplate(builtInAdsPack);
  assert.equal(builtIn.manifest.id, 'ads-vertical');
  assert.equal(builtIn.manifest.renderer.composition, 'ads-video');
  const schemaForPrompt = promptSchema('ads-plan/v1');
  assert.ok(schemaForPrompt.properties.product);
  assert.ok(schemaForPrompt.properties.metadata.required.includes('hashtags'));
  assert.ok(!JSON.stringify(schemaForPrompt).includes('urn:contentkit:slide-plan'));

  // 2. Verify pure workflow template selector rotates independently of single-run render.
  const rotated = [];
  let cursor = 0;
  for (let i = 0; i < 6; i += 1) {
    const step = selectAdsVisualTemplate(cursor);
    rotated.push(step.template);
    cursor = step.next;
  }
  assert.deepEqual(rotated, [...ADS_VISUAL_TEMPLATES, ADS_VISUAL_TEMPLATES[0]]);
  assert.deepEqual(selectAdsVisualTemplate(-5), { template: 'glass', next: 1 });

  // 3. Verify WCAG AA legibility contrast & non-overlapping safe areas across all 5 registered visual templates.
  const safeArea = adsSafeArea({ width: fixtureBaseline.width, height: fixtureBaseline.height, hasCaptions: true });
  assert.ok(safeArea.panelTopLimit > safeArea.progressTop + safeArea.progressHeight);
  assert.ok(safeArea.panelBottomY < safeArea.captionTopLimit, 'content panel must clear caption band');
  for (const visual of ADS_VISUAL_TEMPLATES) {
    const theme = adsVisualTheme(visual);
    assert.ok(
      contrastRatio(theme.titleColor, theme.panelSolid) >= fixtureBaseline.minContrastRatio,
      `${visual} title contrast below WCAG AA`,
    );
    assert.ok(
      contrastRatio(theme.bodyColor, theme.panelSolid) >= fixtureBaseline.minContrastRatio,
      `${visual} body contrast below WCAG AA`,
    );
  }
  const longCtaTypo = adsTypography({
    width: fixtureBaseline.width,
    height: fixtureBaseline.height,
    visualTemplate: 'glass',
    headingLength: fixturePlan.scenes[4].data.heading.length,
    ctaLength: fixturePlan.product.ctaText.length,
  });
  const shortCtaTypo = adsTypography({
    width: fixtureBaseline.width,
    height: fixtureBaseline.height,
    visualTemplate: 'glass',
    headingLength: 20,
    ctaLength: 24,
  });
  assert.ok(longCtaTypo.ctaSize < shortCtaTypo.ctaSize, 'long CTA should adaptively scale down for legibility');
  assert.ok(longCtaTypo.ctaSize >= 10, 'long CTA must remain above minimum readable floor');

  // 4. Verify legacy Ads mapping (both raw ads.config.json and readLegacyContent output).
  const fixtureTemplate = await resolveTemplate(fixtureDir);
  const mappedDirect = mapLegacyAdsPlan(fixtureLegacy, fixtureTemplate);
  assert.equal(mappedDirect.schemaVersion, 1);
  assert.equal(mappedDirect.template, 'glass');
  assert.equal(mappedDirect.scenes.length, fixturePlan.scenes.length);
  assert.deepEqual(mappedDirect.scenes[3].data.imageAssetIds, ['benefit-a', 'benefit-b']);

  const legacyRoot = await mkdtemp(join(tmpdir(), 'contentkit-legacy-ads-'));
  t.after(() => rm(legacyRoot, { recursive: true, force: true }));
  const leaf = join(legacyRoot, 'ads/2026/12/14/lumifold');
  await mkdir(leaf, { recursive: true });
  await writeFile(join(leaf, 'ads.config.json'), JSON.stringify(fixtureLegacy));
  await writeFile(join(leaf, 'title.ads.md'), `${fixturePlan.metadata.title}\n${fixturePlan.metadata.hashtags.join(' ')}\n${fixturePlan.metadata.description}\n`);
  const legacyContent = await readLegacyContent(legacyRoot, { mode: 'ads', date: '2026/12/14', slug: 'lumifold', language: 'vi' });
  const mappedFromContent = mapLegacyAdsPlan(legacyContent, fixtureTemplate);
  assert.equal(mappedFromContent.metadata.description, fixturePlan.metadata.description);

  // 5. Render legacy Ads config end-to-end and verify frame-level parity checkpoints.
  const p = await createAdsProject(t);
  const legacyPath = join(p.root, 'legacy-ads.json');
  await writeFile(legacyPath, JSON.stringify(fixtureLegacy));
  const run = await succeeded(p.start(['render', '--plan', legacyPath, '--template-path', 'pack']).result);
  const state = await jsonFile(join(p.runs, run.runId, 'run.json'));
  const timing = await jsonFile(join(state.video.checkpoints.voice.dir, 'timing.json'));
  const windows = adsWindows(fixturePlan.scenes, timing);

  const captured = new Map();
  for (const cpSpec of fixtureBaseline.checkpoints) {
    const win = windows.find((w) => w.id === cpSpec.id);
    assert.ok(win, `missing window for ${cpSpec.id}`);
    const frame = Math.min(win.endFrame - 1, win.startFrame + cpSpec.offsetFrames);
    const pixels = await captureFrame(state.video.output, frame, {
      width: fixtureBaseline.width,
      height: fixtureBaseline.height,
    });
    captured.set(cpSpec.id, pixels);
    const observed = rgbAt(pixels, fixtureBaseline.topProbe.x, fixtureBaseline.topProbe.y, fixtureBaseline.width);
    closeRgb(observed, cpSpec.expectedTopRgb, fixtureBaseline.topProbe.channelTolerance);
  }

  // Verify multi-image benefits crossfades to benefit-b near end of benefits scene.
  const benefitsWin = windows.find((w) => w.id === 'benefits-dual');
  const benefitsLateFrame = Math.max(benefitsWin.startFrame + 1, benefitsWin.endFrame - 2);
  const benefitsLatePixels = await captureFrame(state.video.output, benefitsLateFrame, {
    width: fixtureBaseline.width,
    height: fixtureBaseline.height,
  });
  const lateRgb = rgbAt(benefitsLatePixels, fixtureBaseline.topProbe.x, fixtureBaseline.topProbe.y, fixtureBaseline.width);
  closeRgb(lateRgb, [113, 76, 22], 18);

  // Verify caption band changes between scenes and stays in bottom caption band.
  const captionBand = (img) => img.subarray(
    safeArea.captionTopLimit * fixtureBaseline.width * 3,
    safeArea.captionBottomY * fixtureBaseline.width * 3,
  );
  assert.notDeepEqual(captionBand(captured.get('hook-lamp')), captionBand(captured.get('cta-long')));

  // Verify long CTA accent pill renders inside safe-area panel region (never overflowing into caption band).
  const ctaPixels = captured.get('cta-long');
  let accentPixelsInSafePanel = 0;
  for (let y = safeArea.panelTopLimit; y < safeArea.panelBottomY; y += 2) {
    for (let x = safeArea.left; x < fixtureBaseline.width - safeArea.right; x += 2) {
      const [r, g, b] = rgbAt(ctaPixels, x, y, fixtureBaseline.width);
      if (r > 210 && g > 70 && g < 150 && b < 90) accentPixelsInSafePanel += 1;
    }
  }
  assert.ok(accentPixelsInSafePanel > 80, `expected orange CTA pill pixels inside safe area, got ${accentPixelsInSafePanel}`);

  const accentPixelsInCaptionBand = [];
  for (let y = safeArea.captionTopLimit; y < fixtureBaseline.height; y += 2) {
    for (let x = 0; x < fixtureBaseline.width; x += 4) {
      const [r, g, b] = rgbAt(ctaPixels, x, y, fixtureBaseline.width);
      if (r > 210 && g > 70 && g < 150 && b < 90) accentPixelsInCaptionBand.push(`${x},${y}=${r},${g},${b}`);
    }
  }
  // Linux draws orange fringes on a few caption glyph edges; one sampled row of the pill would give about 70 hits.
  assert.ok(accentPixelsInCaptionBand.length < 20,
    `CTA pill must not bleed into bottom caption/safe-margin band: ${accentPixelsInCaptionBand.join(' ')}`);

  // Verify another registered visual template (poster) with per-plan theme override renders cleanly and distinctly.
  const posterPlan = { ...fixturePlan, template: 'poster', theme: { accentColor: '#FF2D2D' } };
  const posterPath = join(p.root, 'poster-plan.json');
  await writeFile(posterPath, JSON.stringify(posterPlan));
  const posterRun = await succeeded(p.start(['render', '--plan', posterPath, '--template-path', 'pack']).result);
  const posterState = await jsonFile(join(p.runs, posterRun.runId, 'run.json'));
  const posterFrame = await captureFrame(posterState.video.output, 14, {
    width: fixtureBaseline.width,
    height: fixtureBaseline.height,
  });
  // Poster corner decoration places bright red accent at top-right (absent in glass).
  closeRgb(rgbAt(captured.get('hook-lamp'), fixtureBaseline.width - 8, 8, fixtureBaseline.width), [16, 83, 107], 18);
  closeRgb(rgbAt(posterFrame, fixtureBaseline.width - 8, 8, fixtureBaseline.width), [255, 45, 45], 24);
});

test('V12-A03: invalid schema and out-of-snapshot / wrong-type assets fail before voice and render with stage error and no manifest', async (t) => {
  const p = await createAdsProject(t, { browser: join(tmpdir(), 'missing-ads-browser-must-not-run') });

  // Attempt 1: Invalid Ads plan schema (bad scene type & missing product imageAssetId).
  const badSchema = structuredClone(fixturePlan);
  badSchema.scenes[2] = { id: 'broken-scene', type: 'carousel', narration: 'Sai schema', data: { heading: 'Bad' } };
  const badSchemaPath = join(p.root, 'bad-schema.json');
  await writeFile(badSchemaPath, JSON.stringify(badSchema));
  const attempt1 = await p.start(['render', '--plan', badSchemaPath, '--template-path', 'pack']).result;
  assert.equal(attempt1.code, 2);
  assert.equal(attempt1.output.ok, false);
  assert.equal(attempt1.output.error.code, 'invalid_plan');
  assert.equal(attempt1.output.error.details?.stage, 'preflight');
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  // Attempt 2: Asset outside snapshot.
  const outsideAsset = structuredClone(fixturePlan);
  outsideAsset.scenes[0].data.imageAssetId = 'not-in-snapshot';
  const outsideAssetPath = join(p.root, 'outside-asset.json');
  await writeFile(outsideAssetPath, JSON.stringify(outsideAsset));
  const attempt2 = await p.start(['render', '--plan', outsideAssetPath, '--template-path', 'pack']).result;
  assert.equal(attempt2.code, 2);
  assert.equal(attempt2.output.ok, false);
  assert.equal(attempt2.output.error.code, 'invalid_asset');
  assert.equal(attempt2.output.error.details?.stage, 'preflight');
  assert.match(attempt2.output.error.message, /absent from template assets|outside template snapshot/);
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  // Extra check: Wrong asset type (font asset used as image) stops before voice/render.
  const wrongType = structuredClone(fixturePlan);
  wrongType.scenes[0].data.imageAssetId = 'ads-font';
  const wrongTypePath = join(p.root, 'wrong-type.json');
  await writeFile(wrongTypePath, JSON.stringify(wrongType));
  const attempt3 = await p.start(['render', '--plan', wrongTypePath, '--template-path', 'pack']).result;
  assert.equal(attempt3.code, 2);
  assert.equal(attempt3.output.ok, false);
  assert.equal(attempt3.output.error.code, 'invalid_asset');
  assert.equal(attempt3.output.error.details?.stage, 'preflight');

  // Extra check: Legacy config with remote URL stops before voice/render.
  const remoteLegacy = structuredClone(fixtureLegacy);
  remoteLegacy.scenes[0].data.image = 'https://example.invalid/remote.png';
  const remoteLegacyPath = join(p.root, 'remote-legacy.json');
  await writeFile(remoteLegacyPath, JSON.stringify(remoteLegacy));
  const attempt4 = await p.start(['render', '--plan', remoteLegacyPath, '--template-path', 'pack']).result;
  assert.equal(attempt4.code, 2);
  assert.equal(attempt4.output.ok, false);
  assert.equal(attempt4.output.error.code, 'invalid_asset');
  assert.equal(attempt4.output.error.details?.stage, 'preflight');

  // Verify ZERO voice synthesis happened across all invalid attempts and zero manifests published.
  await assert.rejects(readFile(p.audit, 'utf8'), { code: 'ENOENT' });
  assert.deepEqual(await listCommittedManifests(p.exports), []);
});

test('V12-A04: cancelled run preserves pinned profile and pack after default config change and rollback, resumes and commits 2 matching hashes', { timeout: 180_000 }, async (t) => {
  const baseUrl = await startMockGateway(t, fixturePlan);
  const markerRoot = await mkdtemp(join(tmpdir(), 'contentkit-ads-browser-'));
  t.after(() => rm(markerRoot, { recursive: true, force: true }));
  const marker = join(markerRoot, 'browser.pid');
  const onceMarker = join(markerRoot, 'once');
  const realBrowser = await findBrowser(process.env);
  const wrapper = join(markerRoot, 'browser');
  await writeFile(wrapper, `#!/bin/sh
case " $* " in
  *--remote-debugging-port*)
    if [ ! -f ${shQuote(onceMarker)} ]; then
      : > ${shQuote(onceMarker)}
      ${shQuote(realBrowser)} "$@" &
      chrome_pid=$!
      profile=''
      for argument in "$@"; do
        case "$argument" in
          --user-data-dir=*) profile=${'${argument#--user-data-dir=}'} ;;
        esac
      done
      while [ -n "$profile" ] && [ ! -s "$profile/DevToolsActivePort" ]; do
        kill -0 "$chrome_pid" || exit 1
        sleep 0.05
      done
      echo "$chrome_pid" > ${shQuote(marker)}
      wait "$chrome_pid"
      exit $?
    fi
    ;;
esac
exec ${shQuote(realBrowser)} "$@"
`, { mode: 0o700 });

  const p = await createAdsProject(t, { gateway: baseUrl, browser: wrapper });

  // 1. Start an Ads run with explicit valid profile override (--voice-profile promo-preset) and stop it during render.
  const { child, result } = p.start([
    'run', '--text', 'Đèn bàn học chống cận', '--template-path', 'pack', '--voice-profile', 'promo-preset',
  ]);
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM'); });
  const chromePid = Number(await waitForMarker(marker, result));
  assert.ok(chromePid > 0);
  const [runId] = (await readdir(p.runs)).filter((name) => /^[a-f0-9-]{36}$/.test(name));
  const runDir = join(p.runs, runId);
  const preCancel = await jsonFile(join(runDir, 'run.json'));
  assert.equal(preCancel.video.state, 'render');
  assert.equal(preCancel.video.settings.profile.profileId, 'promo-preset');
  const pinnedTemplateHash = preCancel.templateHash;
  const pinnedProfile = structuredClone(preCancel.video.settings.profile);

  // Interrupt before commit -> clean staging, kill Chromium, release host lock, no manifest published.
  child.kill('SIGTERM');
  const interrupted = await result;
  assert.notEqual(interrupted.code, 0);
  assert.equal((await jsonFile(join(runDir, 'run.json'))).video.state, 'cancelled');
  assert.throws(() => process.kill(chromePid, 0), { code: 'ESRCH' });
  const mediaEntries = (await readdir(join(runDir, 'media'))).sort();
  assert.ok(mediaEntries.every((name) => !name.endsWith('.staging')));
  assert.deepEqual(await listCommittedManifests(p.exports), []);

  // Verify S03/V05 host lock was released after child exit.
  const competitorLease = await acquireMediaHostLock({ jobId: 'v12-competitor', ownerKind: 'render', env: p.env });
  await competitorLease.release();

  // 2. Mutate default config, mutate profile definitions, mutate pack on disk, AND disable Ads capability for new jobs (rollback).
  const mutatedConfig = {
    ...p.configData,
    capabilities: { disabledRenderers: ['ads-video'] },
    render: { background: '#ff00ff', accent: '#00ff00' },
    tts: {
      defaultProfileByLanguage: { vi: 'new-default' },
      defaultProfileByMode: { ads: 'new-default' },
      profiles: {
        'new-default': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: p.pythonBin,
          model: voiceBaseline.model,
          tempo: 1.3,
          voice: { kind: 'preset', name: 'Completely Different Voice' },
        },
        'promo-preset': {
          engine: 'vieneu',
          language: 'vi',
          pythonBin: p.pythonBin,
          model: voiceBaseline.model,
          tempo: 1.4,
          voice: { kind: 'preset', name: 'Mutated Preset Name' },
        },
      },
    },
  };
  await writeFile(p.configPath, stringify(mutatedConfig));
  await rm(p.pack, { recursive: true, force: true });

  // Verify rollback blocks NEW Ads jobs while keeping old runs resumable.
  const blockedNew = await p.start(['run', '--text', 'Job mới sau rollback', '--template', 'ads-vertical']).result;
  assert.equal(blockedNew.code, 3);
  assert.equal(blockedNew.output.ok, false);
  assert.equal(blockedNew.output.error.code, 'capability_unavailable');

  // 3. Resume the old run -> MUST still use pinned profile & pinned pack snapshot & commit 2 verified hashes.
  await succeeded(p.start(['resume', '--run-id', runId]).result);

  // Verify zero re-synthesis (reused voice checkpoint with pinned promo-preset).
  const voiceCalls = (await readFile(p.audit, 'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(voiceCalls.length, 1);
  assert.equal(voiceCalls[0].mode, 'preset');
  assert.equal(voiceCalls[0].voice, 'Promo Voice');

  const finalState = await jsonFile(join(runDir, 'run.json'));
  assert.equal(finalState.templateHash, pinnedTemplateHash);
  assert.deepEqual(finalState.video.settings.profile, pinnedProfile);
  assert.equal(finalState.video.state, 'completed');

  // Verify committed manifest has 2 SHA-256 hashes matching BOTH MP4 and publish-meta/v1 sidecar.
  const manifests = await listCommittedManifests(p.exports);
  assert.equal(manifests.length, 1);
  const { manifest, publishMeta, videoPath, publishMetaPath } = await validatePublishedArtifact({
    exportRoot: p.exports,
    manifestPath: finalState.video.manifestPath,
    expectedRunId: runId,
  });
  const actualMp4Sha = await sha256File(videoPath);
  const actualMetaSha = await sha256File(publishMetaPath);
  assert.equal(manifest.video.sha256, actualMp4Sha);
  assert.equal(manifest.publishMeta.sha256, actualMetaSha);
  assert.equal(manifest.artifactId, computeArtifactId(actualMp4Sha, actualMetaSha));
  assert.equal(publishMeta.schemaVersion, 1);
  assert.equal(publishMeta.title, fixturePlan.metadata.title);
  assert.deepEqual(publishMeta.hashtags, fixturePlan.metadata.hashtags);
  assert.deepEqual(publishMeta.narration, fixturePlan.scenes.map((scene) => scene.narration), 'V42-A narration for Ads');
  assert.equal(publishMeta.durationSeconds, manifest.media.durationSeconds, 'V42-A duration for Ads');

  // Re-running resume is idempotent and keeps the committed artifact intact.
  await succeeded(p.start(['resume', '--run-id', runId]).result);
  assert.equal((await listCommittedManifests(p.exports)).length, 1);
});

test('V12 host lock blocks concurrent Ads render with lock_busy (exit 3)', async (t) => {
  const p = await createAdsProject(t);
  const lease = await acquireMediaHostLock({ jobId: 'active-render', ownerKind: 'render', env: p.env });
  t.after(() => lease.release());
  const blocked = await p.start(['render', '--plan', 'pack/plan.json', '--template-path', 'pack']).result;
  assert.equal(blocked.code, 3);
  assert.equal(blocked.output.ok, false);
  assert.equal(blocked.output.error.code, 'lock_busy');
  assert.deepEqual(await listCommittedManifests(p.exports), []);
});
