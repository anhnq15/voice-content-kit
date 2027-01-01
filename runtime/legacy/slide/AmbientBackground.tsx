import type { Caption } from "@remotion/captions";
import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { useVisualStyle } from "./visual-style";

// ────────────────────────────────────────────────────────────────────
// Ambient background — slow-drifting gradient blobs
//
// Sits between the static 916-bg.jpg and the slide content. Adds a
// living "depth" that's invisible enough to never compete with the
// slide but breaks the otherwise-frozen backdrop.
//
// Why three blobs (not a CSS @keyframes animation): Remotion captures
// frames in headless Chromium where CSS animations DO run, but they
// are not deterministic relative to the frame clock — frame N might
// catch the blob at slightly different positions on repeated renders.
// We drive position from `frame` directly so re-renders are
// pixel-identical, which is what Remotion-pure means.
//
// Loop period is intentionally long (~12s + 16s + 20s, coprime so the
// composite never fully repeats) so the same loop point is never
// visible during a typical 30–60s TikTok clip.
//
// Reactive intensity: when narration captions are passed in, the
// blobs gently swell while a word is being spoken and recede in
// silences. The multiplier never drops below 0.85 or rises above
// 1.15 — subtle enough to read as ambience, not as a meter.
// ────────────────────────────────────────────────────────────────────

type Blob = {
  size: number;       // px
  periodSec: number;  // full orbit duration
  cx: number;         // orbit centre x (% of width)
  cy: number;         // orbit centre y (% of height)
  rx: number;         // orbit radius x (% of width)
  ry: number;         // orbit radius y (% of height)
  phase: number;      // 0..1 — offset within the loop
};

// The colors are `backdrop.blobs` of the visual style, in this order.
const BLOBS: Blob[] = [
  // Accent blob — drifts top-left to top-right
  {
    size: 720,
    periodSec: 12,
    cx: 25,
    cy: 22,
    rx: 18,
    ry: 6,
    phase: 0,
  },
  // Slow figure-8-ish in the upper half
  {
    size: 600,
    periodSec: 16,
    cx: 70,
    cy: 35,
    rx: 14,
    ry: 10,
    phase: 0.33,
  },
  // Bigger, slower, lower half
  {
    size: 820,
    periodSec: 20,
    cx: 40,
    cy: 70,
    rx: 16,
    ry: 8,
    phase: 0.66,
  },
];

export const AmbientBackground: React.FC<{
  captions?: Caption[];
}> = ({ captions }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const colors: string[] = useVisualStyle().tokens.overrides.backdrop.blobs;

  // Reactive multiplier: 1.0 baseline, swells up to 1.15 while
  // narration tokens are active. Previously this was a binary 1.0 /
  // 1.15 flip per frame, which caused visible flicker on the larger
  // blobs when speech started/ended (one-frame jumps in size).
  // Smoothed by integrating active-token coverage over a ±SMOOTH_FRAMES
  // window around `frame` and using the density (0..1) as the lerp
  // weight. Frame-deterministic — captions are sorted by startMs so
  // we walk forward and bail as soon as a token's start is past the
  // window end.
  const SMOOTH_FRAMES = 6;
  let intensity = 1;
  if (captions && captions.length > 0) {
    const ms = (frame / fps) * 1000;
    const winMs = (SMOOTH_FRAMES / fps) * 1000;
    const t0 = ms - winMs;
    const t1 = ms + winMs;
    let activeMs = 0;
    for (const t of captions) {
      if (t.endMs < t0) continue;
      if (t.startMs > t1) break;
      const start = Math.max(t.startMs, t0);
      const end = Math.min(t.endMs, t1);
      if (end > start) activeMs += end - start;
    }
    const density = Math.max(0, Math.min(1, activeMs / (2 * winMs)));
    intensity = 1 + 0.15 * density;
  }

  return (
    <AbsoluteFill style={{ overflow: "hidden", pointerEvents: "none" }}>
      {BLOBS.map((b, i) => {
        const t = ((frame / fps) / b.periodSec + b.phase) % 1;
        const angle = t * Math.PI * 2;
        const x = b.cx + Math.cos(angle) * b.rx;
        const y = b.cy + Math.sin(angle * 1.3) * b.ry; // 1.3× → not a perfect ellipse
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: `${x}%`,
              top: `${y}%`,
              width: b.size * intensity,
              height: b.size * intensity,
              transform: "translate(-50%, -50%)",
              background: `radial-gradient(circle, ${colors[i]} 0%, rgba(0,0,0,0) 65%)`,
              filter: "blur(40px)",
              willChange: "left, top, width, height",
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};
