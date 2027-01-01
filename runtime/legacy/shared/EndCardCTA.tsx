import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { symbolFamily } from "../slide/fonts";
import { useTheme } from "../slide/theme";

// ────────────────────────────────────────────────────────────────────
// EndCardCTA — overlay text that appears in the last ~1.5s of the
// end-card video, giving the viewer a clear instruction to follow
// the channel. Sits ABOVE the end-card video.
//
// Visual: large heading ("Theo dõi để xem thêm") with a small arrow
// glyph that slides in and animates a subtle bob to draw the eye.
// Drives all motion from `frame`.
// ────────────────────────────────────────────────────────────────────

const ENTRANCE_FRAMES = 12;

export const EndCardCTA: React.FC<{
  handle?: string;
  totalFrames: number;
}> = ({ handle = "@anhnq41", totalFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { COLORS, bodyFont, r, shade, halo } = useTheme();

  // Show in the last 60% of the end-card.
  const startFrame = Math.round(totalFrames * 0.4);
  if (frame < startFrame) return null;

  const enter = spring({
    frame: frame - startFrame,
    fps,
    config: { damping: 14, stiffness: 130, mass: 0.8 },
    durationInFrames: ENTRANCE_FRAMES * 2,
  });

  // Bobbing arrow — gentle vertical sine, frame-driven.
  const bobSec = (frame - startFrame) / fps;
  const bobY = Math.sin(bobSec * Math.PI * 1.5) * 6;

  const opacity = enter;
  const liftY = interpolate(enter, [0, 1], [40, 0]);

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        alignItems: "center",
        paddingTop: 780,
        // Anchor to the upper third — the end-card art has its own
        // foreground around the centre/bottom, so the CTA reads best
        // sitting above it.
        alignContent: "flex-start",
      }}
    >
      <div
        style={{
          opacity,
          transform: `translateY(${liftY}px)`,
          fontFamily: bodyFont,
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 24,
          textShadow: `0 4px 24px ${shade(0.7)}`,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 18,
            padding: "20px 38px",
            borderRadius: r(999),
            background: COLORS.accentGradient,
            color: COLORS.onAccent,
            fontWeight: 900,
            fontSize: 52,
            letterSpacing: "0.5px",
            boxShadow: `0 16px 48px ${halo(0.6)}`,
          }}
        >
          <span style={{ transform: `translateY(${bobY}px)`, fontSize: 56, fontFamily: `"${symbolFamily}", "${bodyFont}"` }}>
            ↓
          </span>
          {handle}
        </div>
      </div>
    </AbsoluteFill>
  );
};
