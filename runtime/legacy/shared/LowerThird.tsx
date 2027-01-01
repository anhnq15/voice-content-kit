import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { shadows, useTheme } from "../slide/theme";

// ────────────────────────────────────────────────────────────────────
// LowerThird — TV-style namecard that slides in from the left for
// ~2.5s at the start of the composition and slides back out. Reads
// "@anhnq41 · Tin tức công nghệ".
//
// Sits in the lower-third zone (above the caption pill, below the
// slide content) so it never collides with content. Pure
// frame-driven so it's deterministic in headless render.
// ────────────────────────────────────────────────────────────────────

const SHOW_FROM_FRAME = 6; // start ~0.2s in
const SHOW_DURATION_SEC = 2.4;
const HIDE_DURATION_SEC = 0.5;

export const LowerThird: React.FC<{
  handle?: string;
  tagline?: string;
  bottom?: number;
}> = ({ handle = "@anhnq41", tagline = "Tin tức công nghệ", bottom = 480 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens, COLORS, bodyFont, r, border, tint, shade, halo, shadow } = useTheme();
  const showEndFrame =
    SHOW_FROM_FRAME + Math.round(SHOW_DURATION_SEC * fps);
  const hideEndFrame = showEndFrame + Math.round(HIDE_DURATION_SEC * fps);
  if (frame > hideEndFrame) return null;

  // Slide-in
  const enter = spring({
    frame: frame - SHOW_FROM_FRAME,
    fps,
    config: { damping: 16, stiffness: 130, mass: 0.9 },
    durationInFrames: Math.round(0.55 * fps),
  });
  // Slide-out (after the hold window)
  const exit = interpolate(
    frame,
    [showEndFrame, hideEndFrame],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const offset = -(1 - enter) * 80 + exit * -80;
  const opacity = enter * (1 - exit);

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div
        style={{
          position: "absolute",
          left: 60,
          bottom,
          transform: `translateX(${offset}px)`,
          opacity,
          fontFamily: bodyFont,
          display: "flex",
          alignItems: "center",
          gap: 14,
          padding: "14px 26px 14px 22px",
          borderRadius: r(16),
          backgroundColor: tokens.overrides.overlay.card,
          border: `${border(1)}px solid ${tint(0.1)}`,
          boxShadow: shadows(shadow(`0 8px 24px ${shade(0.45)}`), `0 0 30px ${halo(0.2)}`),
        }}
      >
        <span
          style={{
            width: 6,
            height: 36,
            borderRadius: r(3),
            background: COLORS.accentGradient,
          }}
        />
        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          <span
            style={{
              color: COLORS.text,
              fontWeight: 900,
              fontSize: 26,
              letterSpacing: "0.5px",
            }}
          >
            {handle}
          </span>
          <span
            style={{
              color: COLORS.dim,
              fontWeight: 600,
              fontSize: 18,
              letterSpacing: "1px",
              textTransform: "uppercase",
            }}
          >
            {tagline}
          </span>
        </div>
      </div>
    </AbsoluteFill>
  );
};
