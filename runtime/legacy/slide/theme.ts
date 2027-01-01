import type { CSSProperties } from "react";
import { interpolate, spring } from "remotion";
import type { SlideStatus } from "../schema";
import { DEFAULT_STYLE_ID, fontStack } from "../../visual-style.mjs";
import { paperThemeOf } from "./paperTheme";
import { useVisualStyle, type VisualStyle } from "./visual-style";

// Every color, shape and entrance below comes from the visual style of the run
// (runtime/styles). Flat JS values rather than CSS variables: Remotion captures
// computed styles per frame, and several layers mix the accent.
const build = (style: VisualStyle) => {
  const { tokens, border, gloss, shade, shadow } = style;
  const { colors, fonts, motion, overrides } = tokens;
  const { pace } = motion;
  // `fade` keeps an entrance without its shift and scale.
  const still = motion.entrance === "fade";
  const classic = tokens.id === DEFAULT_STYLE_ID;
  // `classic` names no generic family: a sign without a glyph keeps the host font it has today.
  const textFont = (family: string): string => (classic ? family : fontStack(family));

  const COLORS = {
    bg: colors.background,
    bgGradient: `radial-gradient(circle at 50% 50%, ${overrides.backdrop.glow} 0%, ${colors.background} 100%)`,
    // Solid-ish frosted panel. Denser than a 5% white wash because we no
    // longer use backdrop-filter (too expensive per-frame in headless
    // Chromium); this reads as a glass card on its own over the dark bg.
    panel: colors.surface,
    panelEdge: colors.line,
    text: colors.text,
    dim: colors.muted,
    accent: colors.accent,
    accentGradient: `linear-gradient(135deg, ${colors.accent} 0%, ${colors.accentEnd} 100%)`,
    onAccent: colors.onAccent,
    ok: colors.ok,
    fail: colors.fail,
    pending: colors.warn,
  };

  // On the paper sheet a card looks like the cards of the paper scenes.
  const GLASS_STYLE: CSSProperties = style.paper ? paperThemeOf(style).paperCard({ width: 5, radius: 24, shadow: [12, 12] }) : {
    backgroundColor: COLORS.panel,
    // Inner-light: a thin highlight at the top-edge sells the glass
    // surface as a 3D plane catching ambient light. Combined with the
    // existing drop-shadow it gives cards real depth without
    // backdrop-filter (which is too expensive per-frame at 1080×1920).
    backgroundImage: `linear-gradient(180deg, ${gloss(0.1)} 0%, ${gloss(0.02)} 8%, ${gloss(0)} 22%)`,
    border: `${border(1)}px solid ${COLORS.panelEdge}`,
    boxShadow: shadow(`0 8px 32px 0 ${shade(0.37)}, inset 0 1px 0 0 ${gloss(0.08)}`),
  };

  // Silver display gradient for hero titles. Mirrors --ds-title-grad in
  // public/ds.css so SlideVideo titles match HtmlTour titles.
  const [top, middle, bottom] = overrides.title.slide;
  const TITLE_GRADIENT = `linear-gradient(180deg, ${top} 0%, ${middle} 55%, ${bottom} 100%)`;

  const enter = (
    frame: number,
    fps: number,
    delaySec: number,
    durationSec: number,
    config: { damping: number; stiffness: number; mass: number },
  ): number =>
    spring({
      frame: frame - Math.round(delaySec * pace * fps),
      fps,
      config,
      durationInFrames: Math.round(durationSec * pace * fps),
    });

  const fadeUp = (frame: number, fps: number, delaySec = 0): CSSProperties => {
    const progress = enter(frame, fps, delaySec, 0.6, { damping: 12, stiffness: 100, mass: 0.8 });
    return {
      opacity: progress,
      transform: still ? undefined : `translateY(${interpolate(progress, [0, 1], [30, 0])}px)`,
    };
  };

  // Bouncy pop-in: scale + fade with a small overshoot. Used for items
  // that need more "punch" than fadeUp — bullets, quiz options, badges.
  // damping=8/stiffness=180 gives a clean overshoot at peak ~1.05 then
  // settles in ~14 frames.
  const popIn = (frame: number, fps: number, delaySec = 0): CSSProperties => {
    const progress = enter(frame, fps, delaySec, 0.55, { damping: 8, stiffness: 180, mass: 0.7 });
    return {
      opacity: Math.min(1, progress * 1.5),
      transform: still ? undefined : `scale(${interpolate(progress, [0, 1], [0.85, 1])})`,
      transformOrigin: "left center",
    };
  };

  // Slide-in from the left with fade. Good for items in a vertical list
  // where horizontal motion reads more dynamic than vertical.
  const slideInLeft = (frame: number, fps: number, delaySec = 0): CSSProperties => {
    const progress = enter(frame, fps, delaySec, 0.55, { damping: 12, stiffness: 130, mass: 0.7 });
    return {
      opacity: progress,
      transform: still ? undefined : `translateX(${interpolate(progress, [0, 1], [-60, 0])}px)`,
    };
  };

  // Word-by-word cascade reveal. Returns the per-word style for a given
  // word index. Each word gets a tiny fade+slide entrance that staggers
  // by `perWordSec`. Used for the Title heading hook so the headline
  // feels alive in the first ~1s.
  const wordCascade = (
    frame: number,
    fps: number,
    wordIndex: number,
    startDelaySec = 0,
    perWordSec = 0.08,
  ): CSSProperties => {
    const progress = enter(frame, fps, startDelaySec + wordIndex * perWordSec, 0.4, { damping: 14, stiffness: 160, mass: 0.6 });
    return {
      display: "inline-block",
      opacity: progress,
      transform: still ? undefined : `translateY(${interpolate(progress, [0, 1], [24, 0])}px)`,
    };
  };

  const statusColor = (s: SlideStatus): string => {
    if (s === "ok") return COLORS.ok;
    if (s === "fail") return COLORS.fail;
    if (s === "pending") return COLORS.pending;
    return COLORS.text;
  };

  return {
    ...style,
    /** True for the look without a style, which keeps a few choices a style cannot make. */
    classic,
    COLORS,
    GLASS_STYLE,
    TITLE_GRADIENT,
    headingFont: textFont(fonts.heading),
    bodyFont: textFont(fonts.body),
    /** Factor for the delays and lengths a component computes itself. */
    pace: pace as number,
    still,
    fadeUp,
    popIn,
    slideInLeft,
    wordCascade,
    statusColor,
  };
};

const themes = new WeakMap<VisualStyle, ReturnType<typeof build>>();

/** The visual style of the run in the terms of the slide components. */
export const useTheme = () => {
  const style = useVisualStyle();
  let theme = themes.get(style);
  if (!theme) themes.set(style, (theme = build(style)));
  return theme;
};

/** One box-shadow of several parts; `none` (a style without card shadows) is left out. */
export const shadows = (...parts: string[]): string =>
  parts.filter((part) => part !== "none").join(", ") || "none";

// Slides occupy the top region; the caption band owns the bottom ~400px.
export const CONTENT_BOTTOM_SAFE = 420;

// Pulse "ring" used by callout badges (e.g. the Comparison VS).
// Returns the keyframe-equivalent style at `frame`. Period defaults
// to 1.6s so two pulses are visible in a typical comparison window.
export const pulseRing = (
  frame: number,
  fps: number,
  delaySec = 0,
  periodSec = 1.6,
): CSSProperties => {
  const localFrame = Math.max(0, frame - Math.round(delaySec * fps));
  const periodFrames = Math.round(periodSec * fps);
  const t = (localFrame % periodFrames) / periodFrames; // 0..1
  // Ring expands outward and fades. Drawn as an outline that scales.
  const scale = 1 + t * 0.6; // 1 → 1.6
  const opacity = (1 - t) * 0.7;
  return {
    transform: `scale(${scale})`,
    opacity,
  };
};

export const statusMark = (s: SlideStatus): string => {
  if (s === "ok") return "✓";
  if (s === "fail") return "✕";
  if (s === "pending") return "⋯";
  return "";
};

// ── Number formatting for the stat slide ────────────────────────────
// Format a number with locale grouping AND keep decimal precision
// matching the target. We follow the precision of `target` so the
// counter reads "0 → 1.0 → 1.5 → 2.0" instead of "0 → 1 → 2 → 2"
// when the target is e.g. 4.2.
export const formatStatNumber = (
  value: number,
  target: number,
): string => {
  // Detect target's decimal precision (max 2 places — anything more
  // is noise at TikTok-scale text).
  const targetStr = String(target);
  const dotIdx = targetStr.indexOf(".");
  const decimals =
    dotIdx === -1 ? 0 : Math.min(2, targetStr.length - dotIdx - 1);
  const fixed = value.toFixed(decimals);
  // Group thousands with comma. Keep negative sign at the front.
  const negative = fixed.startsWith("-");
  const [whole, frac] = (negative ? fixed.slice(1) : fixed).split(".");
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const out = frac ? `${grouped}.${frac}` : grouped;
  return negative ? `-${out}` : out;
};

// ── Confetti particle math (frame-deterministic) ────────────────────
// Used by the celebration burst overlay (release slides, milestones,
// stats above a threshold). We pre-compute particle paths once per
// `seed` and then evaluate position by frame — no Math.random() at
// render time, so headless re-renders match exactly.
export type ConfettiPiece = {
  // Start position as percent of frame.
  x0: number;
  y0: number;
  // Initial velocity in viewport-percent / second.
  vx: number;
  vy: number;
  // Rotation rate in deg/sec.
  spin: number;
  size: number;
  color: string;
  startSec: number; // tiny per-piece launch jitter
};

const hash32 = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h >>> 0;
};

// Deterministic pseudo-random in [0, 1) from a 32-bit state.
const mulberry = (seed: number): (() => number) => {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
};

export const generateConfetti = (
  seed: string,
  count: number,
  colors: string[],
): ConfettiPiece[] => {
  const rnd = mulberry(hash32(seed));
  const out: ConfettiPiece[] = [];
  for (let i = 0; i < count; i++) {
    const angle = (rnd() * Math.PI) / 1.5 - Math.PI / 1.5; // -120°..0° (upward fan)
    const speed = 60 + rnd() * 60; // % per second
    out.push({
      x0: 35 + rnd() * 30, // launch from a band near centre
      y0: 70 + rnd() * 5,
      vx: Math.cos(angle - Math.PI / 2) * speed,
      vy: Math.sin(angle - Math.PI / 2) * speed,
      spin: (rnd() * 720) - 360,
      size: 10 + Math.floor(rnd() * 18),
      color: colors[Math.floor(rnd() * colors.length)],
      startSec: rnd() * 0.25,
    });
  }
  return out;
};
