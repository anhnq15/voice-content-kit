import React, { useMemo } from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
  Easing,
} from "remotion";
import type { SlideMotion } from "../schema";

// ────────────────────────────────────────────────────────────────────
// Slide-to-slide transition wrapper
//
// Why: SlideVideo previously hard-cut between Sequences. Audio is
// continuous (manifest-timed) so cuts felt jarring on the eye. This
// wrapper adds a deterministic, frame-driven entrance + exit so two
// adjacent slides cross-fade with a subtle zoom — no extra timing
// math in index.tsx, just wrap the SlideRenderer.
//
// How the cross-fade actually overlaps:
// index.tsx EXTENDS each non-last slide's Sequence by OVERLAP_FRAMES
// frames and stacks them with zIndex by slide index. The slide that
// comes BEFORE keeps rendering for OVERLAP_FRAMES past its boundary
// while the slide AFTER has already started. Combined with the exit
// fade here, that's a true cross-fade. Audio/caption windows in
// `windows[]` are untouched — only the rendering window is extended.
//
// Variants (deterministic per slide id, hashed):
//   - cross-fade (default, gentle scale)
//   - zoom-punch (scale 0.92 → 1 with snappy ease)
//   - slide-up   (translateY 60 → 0)
//   - slide-down (translateY -60 → 0)
//
// Exit is always a fade-out + slight zoom-in so the next slide can
// rise through it cleanly.
// ────────────────────────────────────────────────────────────────────

// Kept symmetric so the next slide's entrance and the previous slide's
// exit complete on the SAME frame, eliminating a small "valley" where
// both slides sat near 50% opacity for a couple of frames before the
// new one finished resolving.
export const ENTRANCE_FRAMES = 8; // ~0.27s @ 30fps
export const EXIT_FRAMES = 8;     // ~0.27s @ 30fps
export const OVERLAP_FRAMES = 8;  // how long the previous slide lingers after its boundary

type Variant =
  | "fade"
  | "zoom"
  | "slide-up"
  | "slide-down"
  | "wipe"
  | "iris"
  | "flip";
// `flip` is intentionally OUT of the random pool: rotating -90° → 0
// (plus 0 → +80 on exit) inside the 8-frame overlap reads as a glitch
// at TikTok scale, and it conflicts visually with the clip-path
// variants (wipe/iris) when adjacent slides pick them. The
// implementation is kept below in case we want to opt a single slide
// into it explicitly via seed override.
const VARIANTS: Variant[] = [
  "fade",
  "zoom",
  "slide-up",
  "slide-down",
  "wipe",
  "iris",
];

const hashSeed = (s: string): number => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
};

export const pickVariant = (seed: string): Variant =>
  VARIANTS[hashSeed(seed) % VARIANTS.length];

export const pickVariantForMotion = (
  seed: string,
  motion: SlideMotion | undefined,
): Variant => {
  if (motion === "calm") return "fade";
  const pool: Variant[] = motion === "punch"
    ? ["zoom", "wipe", "iris"]
    : ["fade", "slide-up", "slide-down"];
  return pool[hashSeed(seed) % pool.length];
};

export const SlideTransition: React.FC<{
  durationInFrames: number;
  seed: string;
  motion?: SlideMotion;
  isFirst?: boolean;
  isLast?: boolean;
  children: React.ReactNode;
}> = ({ durationInFrames, seed, motion, isFirst, isLast, children }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  const variant = useMemo(
    () => motion ? pickVariantForMotion(seed, motion) : pickVariant(seed),
    [seed, motion],
  );

  // Entrance progress 0 → 1 over ENTRANCE_FRAMES.
  const enter = isFirst
    ? 1
    : interpolate(frame, [0, ENTRANCE_FRAMES], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.out(Easing.cubic),
      });

  // Exit progress 0 → 1 over the last EXIT_FRAMES of the slide window.
  // For non-last slides we extend the rendering by OVERLAP_FRAMES (in
  // index.tsx), so the actual exit ramps over the trailing window.
  const exitStart = durationInFrames - EXIT_FRAMES;
  const exit = isLast
    ? 0
    : interpolate(frame, [exitStart, durationInFrames], [0, 1], {
        extrapolateLeft: "clamp",
        extrapolateRight: "clamp",
        easing: Easing.in(Easing.cubic),
      });

  // Combine into a single visual envelope.
  let scale = 1;
  let translateY = 0;
  let opacity = 1;
  let clipPath: string | undefined;
  let extraTransform = "";

  if (variant === "fade") {
    scale = interpolate(enter, [0, 1], [0.96, 1]) * interpolate(exit, [0, 1], [1, 1.04]);
    opacity = enter * (1 - exit);
  } else if (variant === "zoom") {
    scale = interpolate(enter, [0, 1], [0.88, 1]) * interpolate(exit, [0, 1], [1, 1.06]);
    opacity = enter * (1 - exit);
  } else if (variant === "slide-up") {
    translateY = interpolate(enter, [0, 1], [80, 0]) + interpolate(exit, [0, 1], [0, -40]);
    scale = interpolate(exit, [0, 1], [1, 1.02]);
    opacity = enter * (1 - exit);
  } else if (variant === "slide-down") {
    translateY = interpolate(enter, [0, 1], [-80, 0]) + interpolate(exit, [0, 1], [0, 40]);
    scale = interpolate(exit, [0, 1], [1, 1.02]);
    opacity = enter * (1 - exit);
  } else if (variant === "wipe") {
    // Diagonal wipe: a clip-path inset reveals from top-left to
    // bottom-right on entrance and clips out the same way on exit.
    // 0% on enter = nothing visible; 100% = fully visible.
    const reveal = enter * (1 - exit);
    const inset = (1 - reveal) * 100;
    // Reveal from bottom-right corner (the inset shrinks the right
    // and bottom edges).
    clipPath = `inset(0% ${inset}% ${inset}% 0%)`;
    opacity = 1;
  } else if (variant === "iris") {
    // Circular reveal from the centre. Radius grows from 0 → 110%
    // (covers the diagonal). On exit, radius shrinks back to 0.
    const reveal = enter * (1 - exit);
    const r = reveal * 120;
    clipPath = `circle(${r}% at 50% 50%)`;
    scale = interpolate(reveal, [0, 1], [0.94, 1]);
    opacity = 1;
  } else {
    // flip — Y-axis card flip with perspective. Pairs nicely with the
    // OVERLAP_FRAMES cross-fade since both slides are in the DOM.
    const angle = interpolate(enter, [0, 1], [-90, 0]) + interpolate(exit, [0, 1], [0, 80]);
    extraTransform = ` perspective(1400px) rotateY(${angle}deg)`;
    opacity = enter * (1 - exit);
    // Mild back-off so the rotated card doesn't poke past edges.
    scale = interpolate(Math.abs(angle), [0, 90], [1, 0.92]);
  }

  return (
    <AbsoluteFill
      style={{
        opacity,
        transform: `translateY(${translateY}px) scale(${scale})${extraTransform}`,
        transformOrigin: "center center",
        clipPath,
        WebkitClipPath: clipPath,
        // Don't avoid `useFps` parameter — keep referenced so React doesn't
        // complain about unused destructure in some toolchains.
        willChange: "transform, opacity, clip-path",
      }}
      data-fps={fps}
    >
      {children}
    </AbsoluteFill>
  );
};
