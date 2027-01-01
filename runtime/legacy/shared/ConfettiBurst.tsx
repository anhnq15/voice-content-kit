import React from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { generateConfetti } from "../slide/theme";
import { useVisualStyle } from "../slide/visual-style";

// ────────────────────────────────────────────────────────────────────
// ConfettiBurst — frame-deterministic particle overlay used for
// celebratory moments (release slides, "X đạt N stars" stat,
// milestone timeline). Particles launch from a band near the bottom
// in a fan upward, fall under gravity, spin, and fade out.
//
// Usage (inside a Sequence): <ConfettiBurst seed={slide.id} />
// All animation is derived from `seed` (deterministic) and the
// current frame, so re-renders match exactly.
// ────────────────────────────────────────────────────────────────────

const GRAVITY = 60; // % of height per second^2
const LIFE_SEC = 3.5;

export const ConfettiBurst: React.FC<{
  seed: string;
  count?: number;
}> = ({ seed, count = 38 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens, r, lit } = useVisualStyle();
  const colors: string[] = tokens.overrides.confetti;
  const pieces = React.useMemo(
    () => generateConfetti(seed, count, colors),
    [seed, count, colors],
  );

  // Initial pop — first ~0.2s the burst "explodes" outward at full
  // intensity, then physics takes over. We multiply velocities by an
  // initial easing for a punchier launch.
  const launchEase = spring({
    frame,
    fps,
    config: { damping: 12, stiffness: 200, mass: 0.6 },
    durationInFrames: Math.round(0.25 * fps),
  });

  return (
    <AbsoluteFill style={{ pointerEvents: "none", overflow: "hidden" }}>
      {pieces.map((p, i) => {
        const t = Math.max(0, frame / fps - p.startSec);
        if (t <= 0) return null;
        // Position: x grows linearly with vx, y has gravity acceleration.
        const x = p.x0 + p.vx * t * launchEase;
        const y = p.y0 + p.vy * t * launchEase + 0.5 * GRAVITY * t * t;
        const rot = p.spin * t;
        // Lifecycle fade: fade in over 0.05s, fade out over the last 0.6s.
        const lifeLeft = LIFE_SEC - t;
        const opacity =
          lifeLeft <= 0
            ? 0
            : Math.min(1, t / 0.05) * Math.min(1, lifeLeft / 0.6);
        if (opacity <= 0) return null;
        return (
          <div
            key={i}
            style={{
              position: "absolute",
              left: `${x}%`,
              top: `${y}%`,
              width: p.size,
              height: p.size * 0.42,
              backgroundColor: p.color,
              borderRadius: r(2),
              transform: `translate(-50%, -50%) rotate(${rot}deg)`,
              opacity,
              boxShadow: `0 0 8px ${lit(`${p.color}66`)}`,
            }}
          />
        );
      })}
    </AbsoluteFill>
  );
};
