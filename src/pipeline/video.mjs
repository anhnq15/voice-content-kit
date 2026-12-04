import { copyFile, mkdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { atomicWrite, readBounded, sha256 } from '../services/files.mjs';
import { withRunLock } from '../services/lock.mjs';
import { buildCaptions } from '../services/media/captions.mjs';
import { buildRender, renderVersion } from '../services/media/render.mjs';
import { mediaEnv } from '../services/media/settings.mjs';
import { checkpoint, hashFile, keyFor, publishVideo } from '../services/media/store.mjs';
import { audioSamples, batchHelper, buildVoice, verifyTimeline } from '../services/media/voice.mjs';

export async function videoState({ settings, reference, referenceHash }, runDir) {
  if (reference) {
    const data = await readBounded(reference, 64_000_000);
    if (sha256(data) !== referenceHash) throw new Error('Voice reference changed during preflight');
    const ext = extname(reference).toLowerCase();
    const name = referenceHash + (/^\.[a-z0-9]{1,10}$/.test(ext) ? ext : '.audio');
    const directory = join(runDir, 'references');
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await atomicWrite(join(directory, name), data);
    settings = { ...settings, reference: { name, hash: referenceHash } };
  }
  return { state: 'pending', settings };
}

const readJson = async (file, max = 4_000_000) => JSON.parse(await readBounded(file, max));

async function withCapacity(cacheDir, name, work, signal) {
  const slots = join(cacheDir, 'slots');
  await mkdir(slots, { recursive: true });
  return withRunLock(join(slots, name), work, { wait: true, signal });
}

export async function resumeVideo(run, artifacts, config, { signal, onVideoStage } = {}) {
  const video = run.video;
  const { settings } = video;
  const { tools, cacheDir, profile } = settings;
  const env = mediaEnv(config, run.ai);
  const dir = artifacts.runPath(run.id);
  const stage = async (state) => {
    signal?.throwIfAborted();
    video.state = state;
    await artifacts.save(run);
    onVideoStage?.(state);
  };

  try {
    const { template } = await artifacts.snapshots(run);
    const plan = await readJson(join(dir, 'generation', 'plan.json'));
    const fps = template.manifest.renderer.fps;
    const reference = settings.reference && join(dir, 'references', settings.reference.name);
    if (reference && await hashFile(reference) !== settings.reference.hash) throw new Error('Run reference snapshot hash mismatch');

    const ffmpegHash = settings.ffmpegHash ?? await hashFile(tools.ffmpegBin, signal);
    const checkFFmpeg = async () => {
      if (await hashFile(tools.ffmpegBin, signal) !== ffmpegHash) {
        throw new Error('Pinned FFmpeg binary changed. Start an explicit render with the new runtime.');
      }
    };
    await stage('voice');
    const voiceKey = keyFor([1, await hashFile(batchHelper, signal), ffmpegHash, profile, fps,
      settings.reference?.hash, plan.scenes.map(({ id, narration }) => [id, narration])]);
    const voiceFiles = ['audio.wav', 'timing.json'];
    const voice = await checkpoint(join(dir, 'media'), 'voice', voiceKey, voiceFiles, async (work) => {
      const cached = await checkpoint(join(cacheDir, 'voice'), 'voice', voiceKey, voiceFiles,
        (stageDir) => withCapacity(cacheDir, 'vieneu', async () => {
          await checkFFmpeg();
          await buildVoice({ plan, fps, profile, tools, reference, work: stageDir, env, signal });
        }, signal), signal);
      await Promise.all(voiceFiles.map((file) => copyFile(join(cached.dir, file), join(work, file))));
    }, signal);
    const wav = join(voice.dir, 'audio.wav');
    const timing = verifyTimeline(plan, await readJson(join(voice.dir, 'timing.json')), fps, await audioSamples(wav));

    await stage('captions');
    const captionKey = keyFor([1, voiceKey, voice.hashes, settings.captions]);
    const captionFiles = ['captions.json', ...(settings.captions.mode === 'disabled' ? [] : ['captions.srt'])];
    const caption = await checkpoint(join(dir, 'media'), 'captions', captionKey, captionFiles,
      (work) => withCapacity(cacheDir, 'captions', async () => {
        if (settings.captions.mode === 'word' &&
          (await hashFile(settings.captions.modelPath, signal) !== settings.captions.modelHash
           || await hashFile(tools.whisperBin, signal) !== settings.captions.alignerHash)) {
          throw new Error('Pinned Whisper model or binary changed. Start an explicit render with the new configuration.');
        }
        if (settings.captions.mode === 'word') await checkFFmpeg();
        await buildCaptions({ plan, wav, timing, profile: settings.captions, tools, work, env, signal });
      }, signal), signal);
    const captions = await readJson(join(caption.dir, 'captions.json'));

    await stage('render');
    const version = await renderVersion();
    const renderKey = keyFor([version, template.hash, run.artifacts['plan.json'], captionKey, caption.hashes, settings.style]);
    const rendered = await checkpoint(join(dir, 'media'), 'render', renderKey, ['video.mp4', 'media.json'],
      (work) => withCapacity(cacheDir, 'remotion-render', async () => {
        await checkFFmpeg();
        await buildRender({ plan, template, wav, timing, captions, settings, work, env, signal, version });
      }, signal), signal);

    await stage('export');
    const sha256 = rendered.hashes['video.mp4'];
    const output = settings.destination ?? join(settings.outputDir, run.id + '-' + renderKey.slice(0, 16) + '.mp4');
    await publishVideo(join(rendered.dir, 'video.mp4'), output, sha256, signal);
    Object.assign(video, { output, sha256, media: await readJson(join(rendered.dir, 'media.json')),
      checkpoints: { voice, captions: caption, render: rendered } });
    delete video.error;
    await stage('completed');
    return run;
  } catch (error) {
    video.state = signal?.aborted ? 'cancelled' : 'failed';
    video.error = error.message.slice(0, 4000);
    await artifacts.save(run);
    throw error;
  }
}
