import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { BulletsData, SlideTheme } from "../../schema";
import { fontFamily } from "../fonts";
import {
  COLORS,
  CONTENT_BOTTOM_SAFE,
  fadeUp,
  GLASS_STYLE,
  slideAccent,
  slideInLeft,
  statusColor,
  statusMark,
} from "../theme";

export const Bullets: React.FC<{ data: BulletsData; theme?: SlideTheme }> = ({
  data,
  theme,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const accent = slideAccent(theme);

  return (
    <AbsoluteFill
      style={{
        fontFamily,
        padding: 80,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      <div
        data-slide-el="heading"
        style={{
          ...fadeUp(frame, fps, 0),
          color: COLORS.text,
          fontWeight: 900,
          fontSize: 84,
          marginBottom: 120, // Increased
          lineHeight: 1.1,
          letterSpacing: "-1px",
        }}
      >
        {data.heading}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 32 }}>
        {data.items.map((item, i) => {
          const mark = statusMark(item.status);
          const color = statusColor(item.status);
          // A consistent letter badge for option lists (A/B/C/D). Unicode
          // "squared letter" emoji only exist for a few letters, so authoring
          // them as emoji renders inconsistently — render the badge ourselves.
          const isLetter = !!item.emoji && /^[A-Za-z]$/.test(item.emoji.trim());
          // Marks/bullets carry no glyph color of their own, so without this
          // they fall back to black. Tint each to match its own left border:
          // ok=green ✓, fail=red ✕, pending=yellow ⋯, none=accent •.
          const markColor = item.status === "none" ? accent.accent : color;
          return (
            <div
              key={i}
              data-slide-el={`bullet-${i + 1}`}
              style={{
                ...slideInLeft(frame, fps, 0.4 + i * 0.18),
                ...GLASS_STYLE,
                display: "flex",
                alignItems: "center",
                gap: 32,
                borderRadius: 32,
                padding: "32px 40px",
                borderLeft: `8px solid ${item.status === "none" ? accent.accent : color}`,
              }}
            >
              {isLetter ? (
                <span
                  style={{
                    flexShrink: 0,
                    width: 76,
                    height: 76,
                    borderRadius: 20,
                    background: accent.accentGradient,
                    color: COLORS.text,
                    fontWeight: 900,
                    fontSize: 42,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    boxShadow: `0 6px 20px rgba(${accent.accentRgb}, 0.45)`,
                  }}
                >
                  {item.emoji!.trim().toUpperCase()}
                </span>
              ) : item.emoji ? (
                <span
                  style={{ fontSize: 60, filter: "drop-shadow(0 0 10px rgba(0,0,0,0.2))" }}
                >
                  {item.emoji}
                </span>
              ) : (
                <span
                  style={{
                    fontSize: 60,
                    lineHeight: 1,
                    color: markColor,
                    filter: "drop-shadow(0 0 10px rgba(0,0,0,0.2))",
                  }}
                >
                  {mark || "•"}
                </span>
              )}
              <span
                style={{
                  color: COLORS.text,
                  fontWeight: 700,
                  fontSize: 48,
                  lineHeight: 1.2,
                }}
              >
                {item.text}
              </span>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
