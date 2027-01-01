// src/shared/Watermark.tsx

import React, { useMemo } from "react";
import { useTheme } from "../slide/theme";
import defaultBranding from "../data/branding.json";

/**
 * Channel watermark @anhnq41. Position + tilt are deterministic
 * functions of the `seed` string — passing a different seed per
 * scene/slide/segment makes the watermark hop between safe corners
 * instead of sitting in one spot for the whole video.
 *
 * Six anchor positions cover both top/bottom corners and the
 * mid-height edges (rotated -90/+90 so the text reads bottom-up on
 * left, top-down on right). Plus a small per-seed tilt of −10°…+10°
 * for hand-stamped feel. All positions are in the safe zone — clear
 * of avatar (top-right), captions (bottom centre), and end-card.
 *
 * Used by both SlideVideo (per-slide seed) and HtmlTour (per-segment
 * seed). Single source of truth so updates to placement/branding hit
 * both modes at once.
 */
export const Watermark: React.FC<{ seed: string; text?: string }> = ({
  seed,
  text = defaultBranding.label,
}) => {
  const { bodyFont } = useTheme();
  const hash = useMemo(() => {
    let h = 0;
    for (let i = 0; i < seed.length; i++) {
      h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }, [seed]);

  const positions: Array<React.CSSProperties> = [
    { top: 160, left: 60 },
    { top: 160, right: 60 },
    { bottom: 450, left: 60 },
    { bottom: 450, right: 60 },
    { top: "50%", left: 40, transform: "translateY(-50%) rotate(-90deg)" },
    { top: "50%", right: 40, transform: "translateY(-50%) rotate(90deg)" },
  ];

  const pos = positions[hash % positions.length];
  const rotation = (hash % 20) - 10; // -10..+10 deg

  return (
    <div
      style={{
        position: "absolute",
        ...pos,
        transform: pos.transform || `rotate(${rotation}deg)`,
        color: "white",
        // mix-blend-mode: difference makes the watermark legible against
        // any backdrop — dark or light — without bumping opacity high
        // enough to compete with the slide content. Opacity raised
        // slightly (0.10 → 0.18) since difference dampens contrast on
        // mid-tone backgrounds.
        opacity: 0.18,
        fontSize: 28,
        fontWeight: 700,
        fontFamily: bodyFont,
        letterSpacing: 2,
        pointerEvents: "none",
        zIndex: 100,
        mixBlendMode: "difference",
      }}
    >
      {text}
    </div>
  );
};
