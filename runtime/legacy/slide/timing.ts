import type { Caption } from "@remotion/captions";

export type SlideWindow = { fromFrame: number; durationInFrames: number };
export type SlideTiming = { windows: SlideWindow[]; totalFrames: number };

export const WORDS_PER_SECOND = 2.5;

export const countWords = (text: string): number => {
  const t = text.trim();
  return t.length === 0 ? 0 : t.split(/\s+/).length;
};

export const estimateSeconds = (
  narration: string,
  estSeconds?: number,
): number => {
  if (typeof estSeconds === "number" && estSeconds > 0) {
    return estSeconds;
  }
  return Math.max(1, Math.round(countWords(narration) / WORDS_PER_SECOND));
};

const framesBetween = (
  startMs: number,
  endMs: number,
  fps: number,
): SlideWindow => {
  const fromFrame = Math.max(0, Math.round((startMs / 1000) * fps));
  const endFrame = Math.round((endMs / 1000) * fps);
  return { fromFrame, durationInFrames: Math.max(1, endFrame - fromFrame) };
};

export const previewTimeline = (
  slides: { narration: string; estSeconds?: number }[],
  fps: number,
): SlideTiming => {
  let cursorMs = 0;
  const windows: SlideWindow[] = [];
  for (const s of slides) {
    const durMs = estimateSeconds(s.narration, s.estSeconds) * 1000;
    windows.push(framesBetween(cursorMs, cursorMs + durMs, fps));
    cursorMs += durMs;
  }
  return {
    windows,
    totalFrames: Math.max(1, Math.round((cursorMs / 1000) * fps)),
  };
};

export const whisperTimeline = (
  slides: { narration: string; estSeconds?: number }[],
  captions: Caption[],
  audioDurationSeconds: number,
  fps: number,
): SlideTiming => {
  if (captions.length === 0) {
    return previewTimeline(slides, fps);
  }

  const totalDurationMs = audioDurationSeconds * 1000;
  const wordsPerSlide = slides.map((s) => countWords(s.narration));
  const totalWords = wordsPerSlide.reduce((a, b) => a + b, 0);
  const tokenCount = captions.length;

  const cumWords: number[] = [];
  let acc = 0;
  for (const w of wordsPerSlide) {
    cumWords.push(acc);
    acc += w;
  }

  const startMsForSlide = (i: number): number => {
    if (i <= 0) return 0;
    if (i >= slides.length) return totalDurationMs;
    if (totalWords === 0) {
      return (i / slides.length) * totalDurationMs;
    }
    const ratio = cumWords[i] / totalWords;
    const tokenIdx = Math.min(
      tokenCount - 1,
      Math.max(0, Math.round(ratio * tokenCount)),
    );
    return captions[tokenIdx].startMs;
  };

  const MIN_SLIDE_FRAMES = 6;
  const n = slides.length;
  const minGapMs = Math.min(
    (MIN_SLIDE_FRAMES / fps) * 1000,
    totalDurationMs / Math.max(n, 1),
  );

  const starts: number[] = [];
  for (let i = 0; i < n; i++) {
    starts.push(startMsForSlide(i));
  }
  // Enforce strictly-increasing start times with a minimum gap so a
  // degenerate Whisper result (far fewer tokens than slides) cannot
  // collapse multiple slides onto the same frame. Reserve room for the
  // slides that still follow so the sequence always fits the audio.
  for (let i = 1; i < n; i++) {
    const maxAllowed = totalDurationMs - (n - i) * minGapMs;
    starts[i] = Math.min(
      Math.max(starts[i], starts[i - 1] + minGapMs),
      Math.max(starts[i - 1] + minGapMs, maxAllowed),
    );
  }

  const windows: SlideWindow[] = starts.map((startMs, i) => {
    const endMs = i === n - 1 ? totalDurationMs : starts[i + 1];
    return framesBetween(startMs, Math.max(endMs, startMs + minGapMs), fps);
  });

  return {
    windows,
    totalFrames: Math.max(1, Math.round(audioDurationSeconds * fps)),
  };
};

export const captionsFileFor = (audio: string): string =>
  audio.replace(/\.(mp3|wav|m4a|aac|mp4|mov|mkv|webm)$/i, ".json");

export type SlideAudioManifest = {
  slides: { id: string; startMs: number; endMs: number }[];
  totalMs: number;
};

export const manifestFileFor = (audio: string): string =>
  audio.replace(/\.(mp3|wav|m4a|aac)$/i, ".slides.json");

export type CaptionWord = { text: string; startMs: number; endMs: number };

// Caption display words ALWAYS come from `words` (the known narration);
// timing is borrowed from Whisper `tokens` by proportional index. When
// there are no tokens, words are spread evenly over the slide window.
export const alignCaptionWords = (
  words: string[],
  tokens: { startMs: number; endMs: number }[],
  winStartMs: number,
  winEndMs: number,
): CaptionWord[] => {
  if (words.length === 0) {
    return [];
  }
  const span = Math.max(1, winEndMs - winStartMs);
  const startForWord = (i: number): number => {
    if (tokens.length === 0) {
      return winStartMs + (i / words.length) * span;
    }
    const idx = Math.min(
      tokens.length - 1,
      Math.max(0, Math.round((i * tokens.length) / words.length)),
    );
    return tokens[idx].startMs;
  };
  return words.map((w, i) => {
    const startMs = startForWord(i);
    const rawEnd = i === words.length - 1 ? winEndMs : startForWord(i + 1);
    return { text: w, startMs, endMs: Math.max(rawEnd, startMs + 1) };
  });
};

// Padding (ms) added to the LAST slide and to the overall slidesTotal
// so the final word's natural decay isn't clipped by the end-card hand-
// off. The audio Sequence is sized by slidesTotalFrames; when WAV
// length matches manifest.totalMs exactly, any TTS tail decay past
// totalMs gets cut. Holding the last slide visually for an extra
// ~500ms (and pushing end-video by the same) means the audio plays
// out completely, the slide lingers in silence (background music
// still rides), then the end-card cross-fades in — no "chưa nói xong
// đã end" perception.
export const TAIL_HOLD_MS = 500;

// Exact, deterministic slide timing from per-slide synthesized audio
// durations (no transcription). Each slide stays on screen until the next
// slide's audio starts (so it also covers the inter-slide silence); the
// last slide runs to the end of the voiceover + TAIL_HOLD_MS so its final
// syllable can fully decay before the end-card.
export const manifestTimeline = (
  slides: { id: string; narration: string }[],
  manifest: SlideAudioManifest,
  fps: number,
): SlideTiming => {
  const byId = new Map(manifest.slides.map((s) => [s.id, s]));
  const starts = slides.map((s) => byId.get(s.id)?.startMs);
  const totalWithTailMs = manifest.totalMs + TAIL_HOLD_MS;

  const windows: SlideWindow[] = slides.map((s, i) => {
    const start = starts[i];
    if (start === undefined) {
      // Slide has no synthesized audio (e.g. blank narration): keep it
      // out of the way with a minimal window at the previous boundary.
      const prevEnd =
        i > 0
          ? (starts[i - 1] ?? 0) + 1
          : 0;
      return framesBetween(prevEnd, prevEnd + 1, fps);
    }
    // Next slide that actually has audio determines this slide's end.
    // The LAST slide stretches an extra TAIL_HOLD_MS past manifest.totalMs.
    let nextStart = totalWithTailMs;
    for (let j = i + 1; j < slides.length; j++) {
      const ns = starts[j];
      if (ns !== undefined) {
        nextStart = ns;
        break;
      }
    }
    return framesBetween(start, Math.max(nextStart, start + 1), fps);
  });

  return {
    windows,
    totalFrames: Math.max(1, Math.round((totalWithTailMs / 1000) * fps)),
  };
};

// Deterministic, pure Ken Burns motion for an image slide. Frame-driven so
// it is Remotion-pure (no CSS transitions). The image is first HELD still
// showing the whole image (fit to width) for `holdFrames` (~0.5–1s, same
// feel as other slides), then a gentle smoothstep zoom-from-whole:
//   - landscape (aspect > 1.2) with room to zoom in: "pan" — zoom from the
//     whole fit-to-width view into the diagram (capped so the source is
//     never upscaled > 2x; short images are letterboxed) while panning
//     left -> right so it can be read.
//   - otherwise (square/portrait, or a wide image too small to zoom into):
//     "kenburns" — contain (whole image), slow zoom 1 -> 1.10 + small drift.
export type ImageMotion =
  | { mode: "pan"; w: number; h: number; tx: number; ty: number }
  | { mode: "kenburns"; scale: number; txPct: number; tyPct: number };

export const imageMotion = (
  imgW: number,
  imgH: number,
  frame: number,
  durationInFrames: number,
  width: number,
  height: number,
  holdFrames: number,
  preset: "auto" | "still" | "subtle" = "auto",
): ImageMotion => {
  const lastFrame = Math.max(0, durationInFrames - 1);
  const start = Math.min(Math.max(0, holdFrames), lastFrame);
  const denom = Math.max(1, lastFrame - start);
  const a = Math.min(1, Math.max(0, (frame - start) / denom));
  const ae = a * a * (3 - 2 * a); // smoothstep — gentle, 0 during the hold

  // "still" — pin the image. Useful for screenshots that read worst
  // when the camera moves: any pan crops part of the UI, any zoom
  // shifts the centre of attention.
  if (preset === "still") {
    return { mode: "kenburns", scale: 1, txPct: 0, tyPct: 0 };
  }

  // "subtle" — centred zoom only. Same Ken Burns *language* as the
  // default (so it doesn't feel like a different slide engine), but
  // no lateral drift — important UI elements stay centred for the
  // entire slide. Zoom ceiling is 1.18 (≈ +1.3% per second on a 14s
  // slide) — visible enough to register as motion, gentle enough to
  // not crop a centred screenshot's edges.
  if (preset === "subtle") {
    const scale = 1 + 0.18 * ae;
    return { mode: "kenburns", scale, txPct: 0, tyPct: 0 };
  }

  // "auto" — legacy aspect-aware behaviour. Wide images pan L→R;
  // square/portrait zoom + drift.
  const aspect = imgH > 0 ? imgW / imgH : 1;
  if (aspect > 1.2) {
    const zoom = 1.06;
    const coverH = height * zoom;
    // Whole image fit to the frame width (the held intro view) vs the
    // zoomed target — capped so the source is never upscaled > 2x.
    const hWhole = width / aspect;
    const hPan = Math.min(coverH, imgH * 2);
    if (hPan > hWhole + 1) {
      const h = hWhole + (hPan - hWhole) * ae;
      const w = h * aspect;
      const tx = -Math.max(0, w - width) * ae || 0; // canonical 0 (not -0)
      const ty = (height - h) / 2; // center vertically (letterbox or crop)
      return { mode: "pan", w, h, tx, ty };
    }
    // Too small to zoom into -> show whole (kenburns).
  }
  const scale = 1 + 0.1 * ae;
  const txPct = 2.5 * (ae - 0.5) * 2;
  const tyPct = -2 * (ae - 0.5) * 2;
  return { mode: "kenburns", scale, txPct, tyPct };
};
