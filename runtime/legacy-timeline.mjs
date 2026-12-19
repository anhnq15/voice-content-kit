// Kit measured timing → the legacy SlideWindow timeline shared by the ported
// HtmlTour (runtime/legacy-tour.jsx) and SlideVideo (runtime/legacy/slide/adapter.mjs).

/** The 1080x1920 frame the legacy presentation layer draws in. */
export const LEGACY_OUTPUT = { w: 1080, h: 1920 };

/**
 * Legacy SlideWindow per scene. The first scene owns the frames before its
 * narration starts, as the legacy timeline did, and the last runs to the end
 * of the body.
 */
export function legacyWindows(scenes, timing) {
  const starts = timing.scenes.map(({ startSample }, index) => (index === 0 ? 0
    : Math.round(startSample * timing.fps / timing.sampleRate)));
  return scenes.map((scene, index) => {
    const fromFrame = starts[index];
    const end = starts[index + 1] ?? timing.totalFrames;
    return { id: scene.id, fromFrame, durationInFrames: end - fromFrame };
  });
}

/** Word timings for NarrationCaption: Whisper word cues when present, else even spread over the window. */
export function captionTokens(cues, timing) {
  const words = cues.filter(({ text }) => !/\s/u.test(text.trim()));
  if (!words.length || words.length !== cues.length) return [];
  return words.map(({ startSample, endSample }) => ({
    startMs: startSample * 1000 / timing.sampleRate, endMs: endSample * 1000 / timing.sampleRate,
  }));
}
