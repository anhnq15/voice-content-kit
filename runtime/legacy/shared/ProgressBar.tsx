import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import { useTheme } from "../slide/theme";

// Slim top-edge progress bar. Helps long-form (>30s) TikToks retain
// viewers — the visual "remaining time" cue keeps people from
// scrolling away before a punchline.
//
// Sits in its own zIndex band so it overlays slide content but stays
// below avatar/captions. Pointer-events off so Remotion Studio
// interactivity is unaffected.
export const ProgressBar: React.FC<{ totalFrames: number }> = ({
  totalFrames,
}) => {
  const frame = useCurrentFrame();
  const { COLORS, tint, halo } = useTheme();
  const t = Math.max(0, Math.min(1, frame / Math.max(1, totalFrames)));
  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "100%",
          height: 6,
          backgroundColor: tint(0.08),
        }}
      />
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: `${t * 100}%`,
          height: 6,
          background: COLORS.accentGradient,
          boxShadow: `0 0 14px ${halo(0.55)}`,
        }}
      />
    </AbsoluteFill>
  );
};
