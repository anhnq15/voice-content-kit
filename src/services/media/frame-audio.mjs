import { extname } from 'node:path';
import { runProcess } from '../../adapters/process.mjs';
import {
  DEFAULT_AUDIO_RULES,
  buildDuckVolumeExpression,
  buildDuckWindows,
  frameWindows,
  resolveSfxSchedule,
} from '../../../runtime/frame-timeline.mjs';

function localMediaInput(file, format) {
  return ['-protocol_whitelist', 'file', '-f', format, '-i', file];
}

function audioInput(file) {
  return localMediaInput(file, extname(file).slice(1).toLowerCase());
}

export async function probeFrameAudio(file, tools, { env, signal }) {
  const { stdout } = await runProcess(tools.ffprobeBin, [
    '-v', 'error', ...audioInput(file), '-select_streams', 'a:0', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0',
  ], { env, signal, label: 'Probe Frame audio asset' });
  if (stdout.trim() !== 'audio') throw new Error('Frame audio asset must contain an audio track');
}

/**
 * Probe an outro MP4 from the verified snapshot BEFORE launching browser/render.
 * Rejects unreadable or video-less files and resolves the outro length in output frames.
 */
export async function probeOutroVideo(outroFile, renderer, tools, { env, signal }) {
  const { stdout } = await runProcess(
    tools.ffprobeBin,
    ['-v', 'error', ...localMediaInput(outroFile, 'mov'), '-show_streams', '-show_format', '-of', 'json'],
    { env, signal, label: 'Probe Frame outro MP4' },
  );
  const parsed = JSON.parse(stdout);
  const streams = parsed.streams ?? [];
  const video = streams.find(({ codec_type, disposition }) => codec_type === 'video' && !disposition?.attached_pic);
  const audio = streams.find(({ codec_type }) => codec_type === 'audio');
  const durationSeconds = Number(video?.duration ?? parsed.format?.duration);
  if (!video || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 60) {
    throw new Error('Frame outro MP4 must contain a valid video stream with duration between 0 and 60 seconds');
  }
  const outroFrames = Math.max(1, Math.round(durationSeconds * renderer.fps));
  const audioStart = Number(audio?.start_time ?? 0) - Number(parsed.format?.start_time ?? 0);
  return { outroFrames, hasAudio: Boolean(audio), videoIndex: video.index, audioStart: Number.isFinite(audioStart) ? audioStart : 0 };
}

/** Resample the sound of an outro. Sound that starts late keeps its delay: the joins count samples from zero. */
export const outroResample = (sampleRate, { audioStart = 0 } = {}) => (
  `aresample=${sampleRate}${audioStart > 0.01 ? ':async=1:first_pts=0' : ''}`
);

/**
 * Build deterministic audio mixing plan (narration timing, BGM ducking windows, SFX cues).
 */
export function buildFrameAudioPlan({ scenes, timing, frameConfig, planAudio }) {
  const windows = frameWindows(scenes, timing, frameConfig?.transition);
  const duckWindows = buildDuckWindows(timing);
  const bgmCfg = frameConfig?.audio?.bgm ?? {};
  const bgmEnabled = Boolean(bgmCfg.enabled !== false && bgmCfg.assetId);
  const baseVolume = bgmCfg.baseVolume ?? DEFAULT_AUDIO_RULES.bgmBaseVolume;
  const duckedVolume = bgmCfg.duckedVolume ?? DEFAULT_AUDIO_RULES.bgmDuckedVolume;
  const duckExpression = bgmEnabled
    ? buildDuckVolumeExpression(duckWindows, { base: baseVolume, ducked: duckedVolume })
    : null;
  const sfx = resolveSfxSchedule(windows, frameConfig?.audio, planAudio);
  return {
    windows: windows.map(({ id, startFrame, endFrame, startMs, endMs, narrationStartMs, narrationEndMs, transition }) => ({
      id, startFrame, endFrame, startMs, endMs, narrationStartMs, narrationEndMs, transition,
    })),
    duckWindows,
    duckExpression,
    bgm: bgmEnabled
      ? { enabled: true, assetId: bgmCfg.assetId, baseVolume, duckedVolume }
      : { enabled: false, assetId: null, baseVolume, duckedVolume },
    sfx,
  };
}

/**
 * Mux silent rendered Frame video with narration WAV + optional ducked BGM + optional SFX cues.
 * Uses unity-gain alimiter (level=disabled) to prevent unintended digital clipping without altering quiet BGM gain.
 */
export async function mixFrameAudio({
  silentVideo,
  wav,
  bgmPath = null,
  sfxInputs = [],
  audioPlan,
  timing,
  outPath,
  tools,
  work,
  env,
  signal,
}) {
  const hasBgm = Boolean(bgmPath && audioPlan.bgm?.enabled);
  const hasSfx = sfxInputs.length > 0;
  if (!hasBgm && !hasSfx) {
    await runProcess(
      tools.ffmpegBin,
      [
        '-nostdin', '-v', 'error', '-y',
        '-i', silentVideo,
        '-i', wav,
        '-map', '0:v:0', '-map', '1:a:0',
        '-c:v', 'copy',
        '-c:a', 'aac', '-b:a', '192k', '-ar', String(timing.sampleRate),
        '-movflags', '+faststart',
        outPath,
      ],
      { cwd: work, env, signal, label: 'Mux Frame narration MP4' },
    );
    return;
  }

  const inputs = ['-i', silentVideo, '-i', wav];
  const filters = [
    `[1:a]aresample=${timing.sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo[voice]`,
  ];
  const mixLabels = ['[voice]'];
  let nextInput = 2;

  if (hasBgm) {
    inputs.push('-stream_loop', '-1', ...audioInput(bgmPath));
    const expr = audioPlan.duckExpression ?? String(audioPlan.bgm.baseVolume);
    filters.push(
      `[${nextInput}:a]aresample=${timing.sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo,volume='${expr}':eval=frame[bgm]`,
    );
    mixLabels.push('[bgm]');
    nextInput += 1;
  }

  for (let i = 0; i < sfxInputs.length; i += 1) {
    const item = sfxInputs[i];
    inputs.push(...audioInput(item.path));
    const delayPart = item.delayMs > 0 ? `adelay=${item.delayMs}|${item.delayMs},` : '';
    filters.push(
      `[${nextInput}:a]aresample=${timing.sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo,${delayPart}volume=${item.volume}[sfx${i}]`,
    );
    mixLabels.push(`[sfx${i}]`);
    nextInput += 1;
  }

  filters.push(
    `${mixLabels.join('')}amix=inputs=${mixLabels.length}:duration=first:normalize=0,` +
    `alimiter=limit=0.95:attack=5:release=50:level=disabled:latency=1,` +
    `atrim=end_sample=${timing.totalSamples},asetpts=PTS-STARTPTS[a]`,
  );

  await runProcess(
    tools.ffmpegBin,
    [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', filters.join(';'),
      '-map', '0:v:0',
      '-map', '[a]',
      '-c:v', 'copy',
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(timing.sampleRate),
      '-movflags', '+faststart',
      outPath,
    ],
    { cwd: work, env, signal, label: 'Mix Frame narration, BGM and SFX' },
  );
}

/**
 * Join picture and sound separately so AAC padding cannot shift the video boundary.
 * Each audio segment is resized to its measured or frame-derived sample count.
 */
export async function appendFrameOutro({
  bodyPath,
  outroPath,
  outroInfo,
  renderer,
  timing,
  outPath,
  tools,
  work,
  env,
  signal,
}) {
  const { width, height, fps } = renderer;
  const { sampleRate, totalFrames: bodyFrames, totalSamples: bodySamples } = timing;
  const { outroFrames, hasAudio } = outroInfo;
  const totalSamples = Math.round((bodyFrames + outroFrames) * sampleRate / fps);
  const outroSamples = totalSamples - bodySamples;
  const inputs = ['-i', bodyPath, ...localMediaInput(outroPath, 'mov')];
  if (!hasAudio) inputs.push('-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo`);

  const videoFormat = `scale=${width}:${height},setsar=1`;
  // A frame that is not 9:16 shows the whole clip between black bars.
  const outroFormat = Math.abs((width * 16) / (height * 9) - 1) <= 0.01 ? videoFormat
    : `scale=${width}:${height}:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  const audioFormat = 'aformat=sample_fmts=fltp:channel_layouts=stereo';
  const audioSegment = (input, samples, output, resample = `aresample=${sampleRate}`) =>
    `[${input}:a]${resample},${audioFormat},apad=whole_len=${samples},atrim=end_sample=${samples},asetpts=N/SR/TB[${output}]`;
  const filters = [
    `[0:v]${videoFormat},trim=end_frame=${bodyFrames},setpts=PTS-STARTPTS[v0]`,
    `[1:${outroInfo.videoIndex ?? 'v'}]fps=${fps}:eof_action=pass,${outroFormat},tpad=stop_mode=clone:stop=${outroFrames},` +
      `trim=end_frame=${outroFrames},setpts=PTS-STARTPTS[v1]`,
    audioSegment(0, bodySamples, 'a0'),
    audioSegment(hasAudio ? 1 : 2, outroSamples, 'a1', outroResample(sampleRate, outroInfo)),
    `[v0][v1]concat=n=2:v=1:a=0,settb=1/${fps},setpts=N[v]`,
    '[a0][a1]concat=n=2:v=0:a=1,asetpts=N/SR/TB[a]',
  ];

  await runProcess(
    tools.ffmpegBin,
    [
      '-nostdin', '-v', 'error', '-y',
      ...inputs,
      '-filter_complex', filters.join(';'),
      '-map', '[v]',
      '-map', '[a]',
      '-r', String(fps),
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '20',
      '-c:a', 'aac', '-b:a', '192k', '-ar', String(sampleRate),
      '-movie_timescale', String(sampleRate), '-movflags', '+faststart',
      outPath,
    ],
    { cwd: work, env, signal, label: 'Append Frame outro MP4' },
  );
}

export async function mixBackgroundMusic({ input, musicPath, volume, timing, cues, totalFrames, output, tools, work, env, signal }) {
  const { sampleRate, fps } = timing;
  const seconds = totalFrames / fps;
  const totalSamples = Math.round(seconds * sampleRate);
  const windows = [];
  for (const cue of cues.length ? cues : timing.scenes) {
    const startMs = Math.max(0, cue.startSample * 1000 / sampleRate - 80);
    const endMs = cue.endSample * 1000 / sampleRate + 80;
    const last = windows.at(-1);
    if (last && startMs <= last.endMs) last.endMs = Math.max(last.endMs, endMs);
    else windows.push({ startMs, endMs });
  }
  const duck = buildDuckVolumeExpression(windows, { base: volume, ducked: volume / 2 });
  const fadeOut = Math.min(1.5, seconds);
  await runProcess(tools.ffmpegBin, [
    '-nostdin', '-v', 'error', '-i', input, '-stream_loop', '-1', ...audioInput(musicPath),
    '-filter_complex', [
      `[1:a]aresample=${sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo,` +
        `volume='${duck}':eval=frame,afade=t=in:d=${Math.min(seconds, 1)},` +
        `afade=t=out:st=${seconds - fadeOut}:d=${fadeOut}[music]`,
      '[0:a]aformat=sample_fmts=fltp:channel_layouts=stereo[voice]',
      `[voice][music]amix=inputs=2:duration=first:normalize=0,` +
        `alimiter=limit=0.95:attack=5:release=50:level=disabled:latency=1,atrim=end_sample=${totalSamples}[a]`,
    ].join(';'),
    '-map', '0:v:0', '-map', '[a]', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    '-movflags', '+faststart', output,
  ], { cwd: work, env, signal, label: 'Mix background music' });
}
