import React from "react";
import {
  AbsoluteFill,
  Img,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { LogosData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, shadows, useTheme } from "../theme";

// ────────────────────────────────────────────────────────────────────
// Logos slide — grid of brand chips. Used for "X tích hợp với Notion,
// Slack, Linear" or "Built on React + Vite + Tailwind".
//
// Each item can be image-backed (`src` is a public/-relative path) or
// text-only (no src). Text-only items render as labelled chips so the
// channel can mention products even when the logo file isn't checked
// in.
//
// Grid is auto-fit: 2 columns when items ≤ 4, 3 columns up to 9, then
// 4 columns. Aspect-square cells with the logo on top and the brand
// label underneath.
// ────────────────────────────────────────────────────────────────────

const popDelay = (i: number) => 0.25 + i * 0.08;

export const Logos: React.FC<{ data: LogosData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { paper, COLORS, GLASS_STYLE, headingFont, bodyFont, r, border, shade, glow, accentAt, shadow, fadeUp, popIn } = useTheme();
  const cols = data.items.length <= 4 ? 2 : data.items.length <= 9 ? 3 : 4;

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 70,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      {data.heading ? (
        <div
          style={{
            ...fadeUp(frame, fps, 0),
            fontFamily: headingFont,
            color: COLORS.text,
            fontWeight: 900,
            fontSize: 76,
            marginBottom: 16,
            textAlign: "center",
            lineHeight: 1.1,
            letterSpacing: "-1px",
          }}
        >
          {data.heading}
        </div>
      ) : null}
      {data.subheading ? (
        <div
          style={{
            ...fadeUp(frame, fps, 0.1),
            color: COLORS.dim,
            fontWeight: 500,
            fontSize: 36,
            textAlign: "center",
            marginBottom: 56,
            lineHeight: 1.3,
          }}
        >
          {data.subheading}
        </div>
      ) : null}

      <div
        style={{
          display: "grid",
          gridTemplateColumns: `repeat(${cols}, 1fr)`,
          gap: 24,
        }}
      >
        {data.items.map((item, i) => (
          <div
            key={i}
            style={{
              ...popIn(frame, fps, popDelay(i)),
              ...GLASS_STYLE,
              aspectRatio: "1 / 1",
              borderRadius: r(28),
              padding: 24,
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: 16,
              border: `${border(1)}px solid ${accentAt(0.25)}`,
              boxShadow: shadows(shadow(`0 8px 24px ${shade(0.3)}`), `0 0 28px ${glow(0.18)}`),
              ...(paper && { border: GLASS_STYLE.border, boxShadow: GLASS_STYLE.boxShadow }),
              transformOrigin: "center center",
            }}
          >
            {item.src ? (
              <Img
                src={staticFile(item.src)}
                style={{
                  width: "70%",
                  height: "60%",
                  objectFit: "contain",
                  filter:
                    `drop-shadow(0 4px 16px ${shade(0.45)})`,
                }}
              />
            ) : (
              // Text-only fallback — the brand initial in a tinted
              // disc, sized to read at the same scale as a logo would.
              <div
                style={{
                  width: "60%",
                  aspectRatio: "1 / 1",
                  borderRadius: "50%",
                  background: COLORS.accentGradient,
                  color: COLORS.onAccent,
                  fontWeight: 900,
                  fontSize: 64,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  boxShadow: `0 6px 20px ${glow(0.5)}`,
                }}
              >
                {item.label.charAt(0).toUpperCase()}
              </div>
            )}
            <span
              style={{
                color: COLORS.text,
                fontWeight: 800,
                fontSize: 28,
                textAlign: "center",
                lineHeight: 1.1,
              }}
            >
              {item.label}
            </span>
          </div>
        ))}
      </div>
    </AbsoluteFill>
  );
};
