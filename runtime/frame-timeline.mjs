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

export const LIBRARY_RATE_MIN = 0.5;
export const LIBRARY_RATE_MAX = 2;

/**
 * How a Frame library pack timeline of `packSeconds` plays in a scene of
 * `sceneSeconds`. The rate that would fit the pack to the scene is bounded to
 * [0.5, 2]: a shorter scene plays the start of the pack at 2x, a scene longer
 * than 2 x packSeconds plays the whole pack at 0.5x and holds its last frame
 * from `holdFrom` (scene seconds) on.
 */
export function libraryClock(sceneSeconds, packSeconds) {
  const fit = sceneSeconds > 0 ? packSeconds / sceneSeconds : LIBRARY_RATE_MAX;
  const rate = Math.min(LIBRARY_RATE_MAX, Math.max(LIBRARY_RATE_MIN, fit));
  return sceneSeconds * rate > packSeconds + 1e-9 ? { rate, holdFrom: packSeconds / rate } : { rate };
}

/** Pack time shown `sceneSeconds` into the scene; the last frame holds once the pack has played. */
export function libraryTimeAt(sceneSeconds, { rate }, packSeconds) {
  return Math.min(packSeconds - 0.0001, Math.max(0, sceneSeconds) * rate);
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

/** How much text one caption page holds: a narrower caption gets shorter pages, so two lines still hold them. */
export function captionLimits(width) {
  return width >= 800 ? { maxWords: 8, maxChars: 42 } : { maxWords: 6, maxChars: 32 };
}

/**
 * Turn the caption position resolved by overlay-layout.mjs (design pixels) into the inputs of the
 * caption overlay. A default that follows the safe zone moves with the scene's safeZoneProfile.
 */
export function captionPlacement(captions, caption, designHeight) {
  const { anchor, y, x, width, fit, lineWidth, followsSafeZone } = caption;
  return {
    ...captions,
    ...(anchor === 'top' ? { topPx: y } : { bottomPx: followsSafeZone ? captions.bottomPx : designHeight - y }),
    x, width, fit, boxWidth: lineWidth ?? width, maxLines: 2, ...captionLimits(width),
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

export function normalizeChibiPose(pose) {
  if (pose === 'point_right' || pose === 'point-right') return 'point-right';
  if (pose === 'point_left' || pose === 'point-left') return 'point-left';
  if (pose === 'neutral') return 'neutral';
  return null;
}

export function chibiPoseAssetKey(pose) {
  const normalized = normalizeChibiPose(pose);
  if (normalized === 'neutral') return 'neutralAssetId';
  if (normalized === 'point-right') return 'pointRightAssetId';
  if (normalized === 'point-left') return 'pointLeftAssetId';
  return null;
}

const normalizeWord = (value) => String(value ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9đ]+/g, '');

const wordsOf = (text) => String(text ?? '')
  .split(/\s+/)
  .map(normalizeWord)
  .filter(Boolean);

function cuesToAudioWords(cues, sceneId, startSample, endSample) {
  const scoped = (cues ?? []).filter((cue) => (
    cue.sceneId === sceneId && cue.startSample >= startSample && cue.startSample < endSample
  ));
  const words = [];
  for (const cue of scoped) {
    const parts = wordsOf(cue.text);
    if (!parts.length) continue;
    const span = Math.max(1, cue.endSample - cue.startSample);
    for (let i = 0; i < parts.length; i += 1) {
      words.push({
        word: parts[i],
        startSample: Math.round(cue.startSample + (span * i) / parts.length),
        endSample: Math.round(cue.startSample + (span * (i + 1)) / parts.length),
      });
    }
  }
  return words;
}

function findSegmentStartIndex(audioWords, segWords, fromIndex) {
  if (!segWords.length || fromIndex >= audioWords.length) return -1;
  let bestIdx = -1;
  let bestScore = 0;
  for (let i = fromIndex; i < audioWords.length; i += 1) {
    let score = 0;
    const maxLook = Math.min(5, segWords.length);
    for (let j = 0; j < maxLook; j += 1) {
      for (let k = 0; k < 3 && i + j + k < audioWords.length; k += 1) {
        if (audioWords[i + j + k].word === segWords[j]) {
          score += (3 - k) * (j === 0 && k === 0 ? 3 : 1);
          break;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestScore >= 3 ? bestIdx : -1;
}

/**
 * Resolve deterministic intra-scene Chibi pose & highlight cues anchored to measured
 * audio/caption timing. Both pose and highlight read from the exact same switchFrame.
 */
export function resolveChibiSegmentsForWindow(window, cues = [], timing = null) {
  const chibi = window?.chibi;
  if (!chibi) return [];
  const fps = timing?.fps ?? 30;
  const sampleRate = timing?.sampleRate ?? 48000;
  const startFrame = window.startFrame ?? 0;
  const endFrame = Math.max(startFrame + 1, window.endFrame ?? startFrame + 1);

  if (!Array.isArray(chibi.segments) || chibi.segments.length === 0) {
    return [{
      segmentIndex: 0,
      startFrame,
      endFrame,
      pose: normalizeChibiPose(chibi.pose) ?? 'neutral',
      highlight: chibi.highlight ?? null,
    }];
  }

  const segments = chibi.segments;
  const narrStart = window.narrationStartSample ?? Math.round(startFrame * sampleRate / fps);
  const narrEnd = Math.max(narrStart + 1, window.narrationEndSample ?? Math.round(endFrame * sampleRate / fps));
  const narrDurationSamples = narrEnd - narrStart;
  const sceneCues = (cues ?? []).filter((cue) => cue.sceneId === window.id);
  const hasWordCues = sceneCues.length > 1;
  const audioWords = hasWordCues ? cuesToAudioWords(sceneCues, window.id, narrStart, narrEnd) : [];

  const totalWords = segments.reduce((sum, seg) => sum + wordsOf(seg.text).length, 0);
  const resolved = [{
    segmentIndex: 0,
    startFrame,
    pose: normalizeChibiPose(segments[0].pose) ?? 'neutral',
    highlight: segments[0].highlight ?? chibi.highlight ?? null,
  }];

  let lastFrame = startFrame;
  let fromWordIndex = 0;
  let elapsedWords = wordsOf(segments[0].text).length;

  for (let i = 1; i < segments.length; i += 1) {
    const seg = segments[i];
    const segWords = wordsOf(seg.text);
    const fallbackRatio = totalWords > 0 ? elapsedWords / totalWords : i / segments.length;
    let targetSample = null;

    if (audioWords.length > 0) {
      const matchIdx = findSegmentStartIndex(audioWords, segWords, fromWordIndex);
      if (matchIdx >= 0) {
        targetSample = audioWords[matchIdx].startSample;
        fromWordIndex = matchIdx + 1;
      }
    }
    if (targetSample === null) {
      const ratio = typeof seg.at === 'number' ? seg.at : fallbackRatio;
      targetSample = narrStart + ratio * narrDurationSamples;
    }

    const rawFrame = Math.round(targetSample * fps / sampleRate);
    const switchFrame = Math.max(lastFrame + 1, Math.min(endFrame - 1, rawFrame));
    resolved.push({
      segmentIndex: i,
      startFrame: switchFrame,
      pose: normalizeChibiPose(seg.pose) ?? 'neutral',
      highlight: seg.highlight ?? null,
    });
    lastFrame = switchFrame;
    elapsedWords += segWords.length;
  }

  for (let i = 0; i < resolved.length; i += 1) {
    resolved[i].endFrame = i + 1 < resolved.length ? resolved[i + 1].startFrame : endFrame;
  }
  return resolved;
}

/**
 * Single source of truth for Chibi pose & highlight state at a given video frame.
 */
export function frameChibiStateAt(frame, window, cues = [], timing = null) {
  const segments = resolveChibiSegmentsForWindow(window, cues, timing);
  if (!segments.length) return null;
  const active = segments.find((seg) => frame < seg.endFrame) ?? segments.at(-1);
  return {
    pose: active.pose,
    highlight: active.highlight,
    segmentIndex: active.segmentIndex,
    switchFrame: active.startFrame,
    segments,
  };
}

/**
 * Deterministic Chibi presenter stage geometry in 1080x1920 design coordinates.
 * Guarantees safe spacing from cards, explainer text, and caption safe zones.
 */
export function chibiLayoutGeometry(chibiLayout = {}, designWidth = 1080, designHeight = 1920, zone = null) {
  // A pack that declares no placement puts Chibi in the shared presenter zone (PRESENTER_ZONE.chibi).
  if (!chibiLayout?.placement && zone) {
    const { x: left, y, width, height } = zone.chibi;
    const top = y + designHeight - 1920;
    return {
      placement: 'presenter-zone', left, top, width, height, bottom: designHeight - top - height,
      rightFinger: { x: left + width * 0.88, y: top + height * 0.15 },
      leftFinger: { x: left + width * 0.12, y: top + height * 0.15 },
    };
  }
  const placement = chibiLayout?.placement ?? 'left';
  if (placement === 'bottom-center') {
    const height = chibiLayout?.heightPx ?? 360;
    const width = Math.round(height / 1.5);
    const bottom = chibiLayout?.bottomPx ?? 540;
    const left = Math.round((designWidth - width) / 2);
    const top = Math.max(0, designHeight - bottom - height);
    return {
      placement,
      left,
      top,
      width,
      height,
      bottom,
      rightFinger: { x: left + width * 0.86, y: top + height * 0.25 },
      leftFinger: { x: left + width * 0.14, y: top + height * 0.25 },
    };
  }
  const height = chibiLayout?.heightPx ?? 450;
  const width = Math.round(height / 1.5);
  const left = 48;
  const top = chibiLayout?.bottomPx !== undefined
    ? Math.max(0, designHeight - chibiLayout.bottomPx - height)
    : Math.round(designHeight * 0.29);
  return {
    placement: 'left',
    left,
    top,
    width,
    height,
    bottom: designHeight - top - height,
    rightFinger: { x: left + width * 0.88, y: top + height * 0.22 },
    leftFinger: { x: left + width * 0.12, y: top + height * 0.22 },
  };
}
