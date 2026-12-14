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
 * Rejects unreadable or video-less outro files and computes exact frame/sample counts.
 */
export async function probeOutroVideo(outroFile, renderer, sampleRate, tools, { env, signal }) {
  const { stdout } = await runProcess(
    tools.ffprobeBin,
    ['-v', 'error', ...localMediaInput(outroFile, 'mov'), '-show_streams', '-show_format', '-of', 'json'],
    { env, signal, label: 'Probe Frame outro MP4' },
  );
  const parsed = JSON.parse(stdout);
  const streams = parsed.streams ?? [];
  const video = streams.find(({ codec_type }) => codec_type === 'video');
  const audio = streams.find(({ codec_type }) => codec_type === 'audio');
  const durationSeconds = Number(video?.duration ?? parsed.format?.duration);
  if (!video || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 60) {
    throw new Error('Frame outro MP4 must contain a valid video stream with duration between 0 and 60 seconds');
  }
  const outroFrames = Math.max(1, Math.round(durationSeconds * renderer.fps));
  const outroSamples = Math.round(outroFrames * sampleRate / renderer.fps);
  return {
    width: video.width,
    height: video.height,
    durationSeconds,
    outroFrames,
    outroSamples,
    hasAudio: Boolean(audio),
  };
}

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
 * Append a verified outro MP4 onto the assembled Frame body, normalizing dimensions, fps,
 * exact outro frame count, and 48 kHz stereo audio so probeVideo passes deterministically.
 */
export async function appendFrameOutro({
  bodyPath,
  outroPath,
  outroInfo,
  renderer,
  sampleRate,
  outPath,
  tools,
  work,
  env,
  signal,
}) {
  const { width, height, fps } = renderer;
  const { outroFrames, outroSamples, hasAudio } = outroInfo;
  const inputs = ['-i', bodyPath, ...localMediaInput(outroPath, 'mov')];
  const filters = [
    `[0:v]scale=${width}:${height},setsar=1,setpts=PTS-STARTPTS[v0]`,
    `[0:a]aresample=${sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo,asetpts=PTS-STARTPTS[a0]`,
    `[1:v]fps=${fps},scale=${width}:${height},setsar=1,trim=end_frame=${outroFrames},setpts=PTS-STARTPTS[v1]`,
  ];

  if (hasAudio) {
    filters.push(
      `[1:a]aresample=${sampleRate},aformat=sample_fmts=fltp:channel_layouts=stereo,` +
      `apad=whole_len=${outroSamples},atrim=end_sample=${outroSamples},asetpts=PTS-STARTPTS[a1]`,
    );
  } else {
    inputs.push('-f', 'lavfi', '-i', `anullsrc=r=${sampleRate}:cl=stereo`);
    filters.push(
      `[2:a]atrim=end_sample=${outroSamples},asetpts=PTS-STARTPTS[a1]`,
    );
  }

  filters.push('[v0][a0][v1][a1]concat=n=2:v=1:a=1[v][a]');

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
      '-movflags', '+faststart',
      outPath,
    ],
    { cwd: work, env, signal, label: 'Append Frame outro MP4' },
  );
}
