import type { CSSProperties } from "react";
import { interpolate, spring } from "remotion";
import type { SlideStatus, SlideTheme } from "../schema";

export const COLORS = {
  bg: "#080B16",
  bgGradient: "radial-gradient(circle at 50% 50%, #1A1F35 0%, #080B16 100%)",
  // Solid-ish frosted panel. Denser than a 5% white wash because we no
  // longer use backdrop-filter (too expensive per-frame in headless
  // Chromium); this reads as a glass card on its own over the dark bg.
  panel: "rgba(36, 42, 70, 0.62)",
  panelEdge: "rgba(255, 255, 255, 0.12)",
  text: "#FFFFFF",
  dim: "#A0AEC0",
  accent: "#FF7A2F", // Brand orange
  accentGradient: "linear-gradient(135deg, #FF7A2F 0%, #FFB061 100%)",
  ok: "#10B981",
  fail: "#EF4444",
  pending: "#F59E0B", // Amber — pending/warning reads as yellow
};

// Why a flat lookup rather than CSS variables: Remotion captures
// computed styles per frame in headless Chromium. CSS-var swaps work
// but inject a layer of indirection that's harder to reason about
// when several layers (entrance, hover, halo) mix the accent. Flat
// JS values keep the per-slide theme one cheap object lookup.
export type SlideAccent = {
  accent: string;
  accentGradient: string;
  // RGB triplet of `accent` for use inside rgba() shadows/halos. Keeps
  // rgba strings readable at the call site without parsing hex.
  accentRgb: string;
};

// Fixed-brand accent. Per the unified design system the per-slide
// semantic recolor (breaking/release/tip/warning) is retired — every
// theme key resolves to the single brand accent so videos read as one
// channel. Functional ok/fail colors (COLORS.ok / COLORS.fail) still
// carry good/bad meaning for ✓/✗ marks. Keys are retained so existing
// `slide.theme` data stays valid.
const BRAND_ACCENT: SlideAccent = {
  accent: "#FF7A2F",
  accentGradient: "linear-gradient(135deg, #FF7A2F 0%, #FFB061 100%)",
  accentRgb: "255, 122, 47",
};

const ACCENT_THEMES: Record<SlideTheme, SlideAccent> = {
  default: BRAND_ACCENT,
  breaking: BRAND_ACCENT,
  release: BRAND_ACCENT,
  tip: BRAND_ACCENT,
  warning: BRAND_ACCENT,
};

export const slideAccent = (theme?: SlideTheme): SlideAccent =>
  ACCENT_THEMES[theme ?? "default"];

export const GLASS_STYLE: CSSProperties = {
  backgroundColor: COLORS.panel,
  // Inner-light: a thin highlight at the top-edge sells the glass
  // surface as a 3D plane catching ambient light. Combined with the
  // existing drop-shadow it gives cards real depth without
  // backdrop-filter (which is too expensive per-frame at 1080×1920).
  backgroundImage:
    "linear-gradient(180deg, rgba(255,255,255,0.10) 0%, rgba(255,255,255,0.02) 8%, rgba(255,255,255,0) 22%)",
  border: `1px solid ${COLORS.panelEdge}`,
  boxShadow:
    "0 8px 32px 0 rgba(0, 0, 0, 0.37), inset 0 1px 0 0 rgba(255,255,255,0.08)",
};

// Silver display gradient for hero titles. Mirrors --ds-title-grad in
// public/ds.css so SlideVideo titles match HtmlTour titles.
export const TITLE_GRADIENT =
  "linear-gradient(180deg, #FFFFFF 0%, #AAB4C4 55%, #6F7888 100%)";

// Slides occupy the top region; the caption band owns the bottom ~400px.
export const CONTENT_BOTTOM_SAFE = 420;

export const fadeUp = (
  frame: number,
  fps: number,
  delaySec = 0,
): CSSProperties => {
  const progress = spring({
    frame: frame - Math.round(delaySec * fps),
    fps,
    config: { 
      damping: 12,
      stiffness: 100,
      mass: 0.8 
    },
    durationInFrames: Math.round(0.6 * fps),
  });
  
  return {
    opacity: progress,
    transform: `translateY(${interpolate(progress, [0, 1], [30, 0])}px)`,
  };
};

// Bouncy pop-in: scale + fade with a small overshoot. Used for items
// that need more "punch" than fadeUp — bullets, quiz options, badges.
// damping=8/stiffness=180 gives a clean overshoot at peak ~1.05 then
// settles in ~14 frames.
export const popIn = (
  frame: number,
  fps: number,
  delaySec = 0,
): CSSProperties => {
  const progress = spring({
    frame: frame - Math.round(delaySec * fps),
    fps,
    config: {
      damping: 8,
      stiffness: 180,
      mass: 0.7,
    },
    durationInFrames: Math.round(0.55 * fps),
  });
  return {
    opacity: Math.min(1, progress * 1.5),
    transform: `scale(${interpolate(progress, [0, 1], [0.85, 1])})`,
    transformOrigin: "left center",
  };
};

// Slide-in from the left with fade. Good for items in a vertical list
// where horizontal motion reads more dynamic than vertical.
export const slideInLeft = (
  frame: number,
  fps: number,
  delaySec = 0,
): CSSProperties => {
  const progress = spring({
    frame: frame - Math.round(delaySec * fps),
    fps,
    config: { damping: 12, stiffness: 130, mass: 0.7 },
    durationInFrames: Math.round(0.55 * fps),
  });
  return {
    opacity: progress,
    transform: `translateX(${interpolate(progress, [0, 1], [-60, 0])}px)`,
  };
};

// Word-by-word cascade reveal. Returns the per-word style for a given
// word index. Each word gets a tiny fade+slide entrance that staggers
// by `perWordSec`. Used for the Title heading hook so the headline
// feels alive in the first ~1s.
export const wordCascade = (
  frame: number,
  fps: number,
  wordIndex: number,
  startDelaySec = 0,
  perWordSec = 0.08,
): CSSProperties => {
  const delaySec = startDelaySec + wordIndex * perWordSec;
  const progress = spring({
    frame: frame - Math.round(delaySec * fps),
    fps,
    config: { damping: 14, stiffness: 160, mass: 0.6 },
    durationInFrames: Math.round(0.4 * fps),
  });
  return {
    display: "inline-block",
    opacity: progress,
    transform: `translateY(${interpolate(progress, [0, 1], [24, 0])}px)`,
  };
};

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

export const statusColor = (s: SlideStatus): string => {
  if (s === "ok") return COLORS.ok;
  if (s === "fail") return COLORS.fail;
  if (s === "pending") return COLORS.pending;
  return COLORS.text;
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

const CONFETTI_COLORS = [
  "#F59E0B",
  "#EF4444",
  "#10B981",
  "#0EA5E9",
  "#A855F7",
  "#FBBF24",
  "#FFFFFF",
];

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
  count = 38,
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
      color: CONFETTI_COLORS[Math.floor(rnd() * CONFETTI_COLORS.length)],
      startSec: rnd() * 0.25,
    });
  }
  return out;
};
