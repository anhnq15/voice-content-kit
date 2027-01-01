import React from "react";
import {
  AbsoluteFill,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { useTheme } from "../slide/theme";

// ────────────────────────────────────────────────────────────────────
// TopicChipRail — strip of topic/hashtag chips just under the
// progress bar at the top of the frame. Chips slowly drift right →
// left in a marquee so the strip feels alive without competing with
// slide content.
//
// Why frame-driven offset rather than CSS animation: Remotion
// captures each frame in headless Chromium and CSS @keyframes are
// not deterministic against the frame clock — same frame number can
// catch the marquee at slightly different offsets across re-renders.
// We compute offset from the frame so re-renders are pixel-identical.
//
// Visibility envelope: fades in over the first 0.6s of the
// composition, fades out over the last 0.4s. Stays at low opacity
// throughout so it never distracts.
// ────────────────────────────────────────────────────────────────────

const SPEED_PX_PER_SEC = 18; // gentle drift left
const CHIP_GAP = 24;

export const TopicChipRail: React.FC<{
  hashtags: string[];
  totalFrames: number;
}> = ({ hashtags, totalFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { COLORS, bodyFont, r, border, tint } = useTheme();

  if (!hashtags || hashtags.length === 0) return null;

  const fadeIn = interpolate(frame, [0, Math.round(0.6 * fps)], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const fadeOut = interpolate(
    frame,
    [totalFrames - Math.round(0.6 * fps), totalFrames - Math.round(0.2 * fps)],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const opacity = Math.min(fadeIn, fadeOut) * 0.85;

  // Duplicate the hashtag list so the marquee has enough content to
  // fill the rail without ever showing a gap.
  const chips = [...hashtags, ...hashtags, ...hashtags];
  const offsetPx = (frame / fps) * SPEED_PX_PER_SEC;

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        zIndex: 17, // above the progress bar but below the avatar
      }}
    >
      <div
        style={{
          position: "absolute",
          top: 14,
          left: 0,
          right: 0,
          height: 50,
          overflow: "hidden",
          opacity,
          display: "flex",
          alignItems: "center",
        }}
      >
        <div
          style={{
            display: "flex",
            gap: CHIP_GAP,
            transform: `translateX(${-offsetPx}px)`,
            willChange: "transform",
          }}
        >
          {chips.map((tag, i) => (
            <span
              key={i}
              style={{
                flexShrink: 0,
                padding: "6px 18px",
                borderRadius: r(999),
                backgroundColor: tint(0.06),
                border: `${border(1)}px solid ${tint(0.1)}`,
                color: COLORS.text,
                fontFamily: bodyFont,
                fontWeight: 700,
                fontSize: 22,
                letterSpacing: "0.5px",
                textTransform: "lowercase",
                whiteSpace: "nowrap",
              }}
            >
              #{tag.replace(/^#/, "")}
            </span>
          ))}
        </div>
      </div>
    </AbsoluteFill>
  );
};
