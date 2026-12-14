// Deterministic timeline, transitions, branding, captions, and audio mixing rules
// for the Voice Content Kit Frame renderer (aligned with M4 baseline 87f26b2).

export const DEFAULT_TRANSITION = Object.freeze({
  kind: 'cut',
  durationMs: 0,
  color: '#08090d',
});

export const DEFAULT_TRANSITION_DURATION_MS = 180;

export const DEFAULT_AUDIO_RULES = Object.freeze({
  bgmBaseVolume: 0.14,
  bgmDuckedVolume: 0.07,
  sfxVolume: 0.16,
});

export const SAFE_ZONE_BOTTOM = Object.freeze({
  'universal-short': 360,
  tiktok: 360,
  reels: 330,
  shorts: 300,
});

const BRANDING_POSITIONS = Object.freeze([
  { top: 160, left: 60 },
  { top: 160, right: 60 },
  { bottom: 450, left: 60 },
  { bottom: 450, right: 60 },
  { top: '50%', left: 40, baseTransform: 'translateY(-50%) rotate(-90deg)' },
  { top: '50%', right: 40, baseTransform: 'translateY(-50%) rotate(90deg)' },
]);

export function hashSeed(seed) {
  let hash = 0;
  const text = String(seed ?? '');
  for (let i = 0; i < text.length; i += 1) {
    hash = (Math.imul(31, hash) + text.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

export function normalizeTransition(transition, fallback = DEFAULT_TRANSITION) {
  const kind = transition?.kind ?? fallback?.kind ?? 'cut';
  if (kind === 'cut') {
    return { kind: 'cut', durationMs: 0, color: transition?.color ?? fallback?.color ?? DEFAULT_TRANSITION.color };
  }
  const inheritedDuration = fallback?.kind === 'cut' ? undefined : fallback?.durationMs;
  const durationMs = transition?.durationMs ?? inheritedDuration ?? DEFAULT_TRANSITION_DURATION_MS;
  const color = transition?.color ?? fallback?.color ?? DEFAULT_TRANSITION.color;
  return { kind, durationMs: Math.max(0, durationMs), color };
}

/**
 * Compute deterministic frame windows anchored on the measured narration WAV timeline.
 * Scene 0 covers intro lead-in; each subsequent scene starts at its measured narration
 * startSample converted to frames; final scene runs through timing.totalFrames.
 */
export function frameWindows(scenes, timing, defaultTransition = DEFAULT_TRANSITION) {
  const starts = timing.scenes.map(({ startSample }, index) => (
    index === 0 ? 0 : Math.round(startSample * timing.fps / timing.sampleRate)
  ));
  return scenes.map((scene, index) => {
    const startFrame = starts[index];
    const endFrame = index + 1 < scenes.length ? starts[index + 1] : timing.totalFrames;
    const narration = timing.scenes[index];
    const sceneTransition = index === 0 && !scene.transition
      ? { kind: 'cut', durationMs: 0, color: defaultTransition?.color ?? DEFAULT_TRANSITION.color }
      : normalizeTransition(scene.transition, defaultTransition);
    return {
      ...scene,
      index,
      startFrame,
      endFrame,
      startMs: Math.round(startFrame * 1000 / timing.fps),
      endMs: Math.round(endFrame * 1000 / timing.fps),
      narrationStartSample: narration.startSample,
      narrationEndSample: narration.endSample,
      narrationStartMs: Math.round(narration.startSample * 1000 / timing.sampleRate),
      narrationEndMs: Math.round(narration.endSample * 1000 / timing.sampleRate),
      transition: sceneTransition,
    };
  });
}

export function frameAt(frame, windows) {
  const window = windows.find(({ endFrame }) => frame < endFrame) ?? windows.at(-1);
  const localFrame = Math.max(0, frame - window.startFrame);
  return { window, localFrame };
}

/**
 * Deterministic transition overlay state for a frame inside its window.
 * Matches legacy frame-transition.mjs (180ms ease-out cover from #08090d).
 */
export function frameTransitionAt(localFrame, transition, fps) {
  if (!transition || transition.kind === 'cut' || transition.durationMs <= 0) {
    return { active: false, opacity: 0, transform: 'none', color: transition?.color ?? DEFAULT_TRANSITION.color };
  }
  const spanFrames = Math.max(1, Math.round(transition.durationMs * fps / 1000));
  if (localFrame >= spanFrames) {
    return { active: false, opacity: 0, transform: 'none', color: transition.color };
  }
  const progress = Math.max(0, Math.min(1, localFrame / spanFrames));
  const remaining = Math.pow(1 - progress, 3);
  let transform = 'none';
  if (transition.kind === 'slide-left') transform = `translateX(${(remaining * 18).toFixed(3)}%)`;
  else if (transition.kind === 'slide-up') transform = `translateY(${(remaining * 12).toFixed(3)}%)`;
  else if (transition.kind === 'zoom') transform = `scale(${(1 + remaining * 0.08).toFixed(4)})`;
  return {
    active: true,
    opacity: Number(remaining.toFixed(4)),
    transform,
    color: transition.color ?? DEFAULT_TRANSITION.color,
  };
}

export function brandingPosition(seed) {
  const hash = hashSeed(seed);
  const slot = BRANDING_POSITIONS[hash % BRANDING_POSITIONS.length];
  const rotation = (hash % 20) - 10;
  return {
    ...slot,
    transform: slot.baseTransform ?? `rotate(${rotation}deg)`,
  };
}

export function frameCaptionDefaults(captions, packDefaults) {
  const overrides = typeof captions === 'boolean' ? { enabled: captions } : captions;
  return { ...packDefaults, ...overrides };
}

export function captionStyleFor(scene, defaults = {}) {
  const planCap = typeof defaults === 'boolean' ? { enabled: defaults } : (defaults ?? {});
  const sceneCap = typeof scene?.captions === 'boolean' ? { enabled: scene.captions } : (scene?.captions ?? {});
  const enabled = sceneCap.enabled ?? planCap.enabled ?? true;
  const style = sceneCap.style ?? planCap.style ?? 'kinetic';
  const safeZoneProfile = sceneCap.safeZoneProfile ?? planCap.safeZoneProfile ?? 'universal-short';
  return {
    enabled,
    style,
    safeZoneProfile,
    bottomPx: SAFE_ZONE_BOTTOM[safeZoneProfile] ?? SAFE_ZONE_BOTTOM['universal-short'],
  };
}

/**
 * Derive BGM ducking intervals (ms) directly from the measured narration timeline.
 * Narration is always the primary timing track.
 */
export function buildDuckWindows(timing) {
  return (timing?.scenes ?? []).map(({ sceneId, startSample, endSample }) => ({
    sceneId,
    startMs: Math.round(startSample * 1000 / timing.sampleRate),
    endMs: Math.round(endSample * 1000 / timing.sampleRate),
  }));
}

export function buildDuckVolumeExpression(
  windows = [],
  { base = DEFAULT_AUDIO_RULES.bgmBaseVolume, ducked = DEFAULT_AUDIO_RULES.bgmDuckedVolume } = {},
) {
  const active = windows
    .filter((window) => Number.isFinite(window?.startMs) && Number.isFinite(window?.endMs) && window.endMs > window.startMs)
    .map((window) => `between(t,${(window.startMs / 1000).toFixed(3)},${(window.endMs / 1000).toFixed(3)})`)
    .join('+');
  return active ? `if(gt(${active},0),${ducked},${base})` : String(base);
}

/**
 * Resolve exact SFX placement timestamps (ms) against the frame timeline.
 * Priority: explicit plan/scene cues plus pack transition SFX rules on scene boundaries.
 */
export function resolveSfxSchedule(windows, packAudio = {}, planAudio = {}) {
  const packSfx = packAudio?.sfx ?? {};
  const planSfx = planAudio?.sfx ?? {};
  const enabled = planSfx.enabled ?? packSfx.enabled ?? true;
  if (!enabled) return [];

  const defaultVolume = planSfx.volume ?? packSfx.volume ?? DEFAULT_AUDIO_RULES.sfxVolume;
  const byId = new Map(windows.map((window) => [window.id, window]));
  const totalMs = windows.at(-1)?.endMs ?? 0;
  const scheduled = [];
  const explicitFrameStarts = new Set();

  for (const window of windows) {
    if (!window.sfx) continue;
    const delayMs = Math.round(window.startMs + (window.sfx.offsetMs ?? 0));
    if (delayMs < 0 || delayMs >= totalMs) {
      throw new Error(`SFX cue for frame ${window.id} at ${delayMs}ms falls outside content duration (${totalMs}ms)`);
    }
    if ((window.sfx.offsetMs ?? 0) === 0) explicitFrameStarts.add(window.id);
    scheduled.push({
      source: 'scene',
      frameId: window.id,
      assetId: window.sfx.assetId,
      delayMs,
      volume: window.sfx.volume ?? defaultVolume,
    });
  }

  for (const cue of planSfx.cues ?? []) {
    let baseMs = 0;
    if (cue.frameId) {
      const target = byId.get(cue.frameId);
      if (!target) throw new Error(`SFX cue references unknown frame: ${cue.frameId}`);
      baseMs = target.startMs;
      if ((cue.offsetMs ?? 0) === 0) explicitFrameStarts.add(cue.frameId);
    }
    const delayMs = Math.round(baseMs + (cue.offsetMs ?? 0));
    if (delayMs < 0 || delayMs >= totalMs) {
      throw new Error(`Plan SFX cue at ${delayMs}ms falls outside content duration (${totalMs}ms)`);
    }
    scheduled.push({
      source: 'plan',
      frameId: cue.frameId ?? null,
      assetId: cue.assetId,
      delayMs,
      volume: cue.volume ?? defaultVolume,
    });
  }

  const transitionIds = packSfx.transitionAssetIds ?? [];
  if (transitionIds.length > 0 && !planSfx.cues?.length) {
    for (let index = 1; index < windows.length; index += 1) {
      const window = windows[index];
      if (explicitFrameStarts.has(window.id)) continue;
      scheduled.push({
        source: 'transition',
        frameId: window.id,
        assetId: transitionIds[(index - 1) % transitionIds.length],
        delayMs: window.startMs,
        volume: defaultVolume,
      });
    }
  }

  return scheduled.sort((a, b) => a.delayMs - b.delayMs);
}
