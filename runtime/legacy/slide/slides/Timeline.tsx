import React from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { TimelineData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, useTheme } from "../theme";

// ────────────────────────────────────────────────────────────────────
// Timeline slide — vertical milestones with a self-drawing axis line
// down the left side and dot markers that pop in one after another.
//
// Authoring intent: project history ("v1 → v2 → v3"), product
// roadmap, "what changed in 2024 vs 2025". Each item carries a
// `time` (date or version), a short `label`, and an optional `sub`.
//
// All timing is per-item delay so the eye can follow the "down the
// timeline" reading direction. Same animation language as Workflow's
// connector/Connector pattern.
// ────────────────────────────────────────────────────────────────────

const ITEM_DELAY_BASE = 0.3;
const ITEM_DELAY_STEP = 0.22;
const AXIS_X = 60;       // left offset of the axis line
const DOT_SIZE = 36;

export const Timeline: React.FC<{
  data: TimelineData;
}> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { classic, paper, COLORS, GLASS_STYLE, headingFont, bodyFont, pace, r, border, glow, lit, fadeUp, popIn, statusColor } = useTheme();

  // Total axis draw — the line grows from top to where the LAST item
  // dot lands, in lockstep with the dots popping in.
  const totalAxisProgress = spring({
    frame:
      frame - Math.round((ITEM_DELAY_BASE - 0.1) * pace * fps),
    fps,
    config: { damping: 18, stiffness: 80, mass: 0.9 },
    durationInFrames: Math.round(
      (ITEM_DELAY_STEP * data.items.length + 0.4) * pace * fps,
    ),
  });

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 70,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      <div
        style={{
          ...fadeUp(frame, fps, 0),
          fontFamily: headingFont,
          color: COLORS.text,
          fontWeight: 900,
          fontSize: 76,
          marginBottom: 56,
          lineHeight: 1.1,
          letterSpacing: "-1px",
        }}
      >
        {data.heading}
      </div>

      <div style={{ position: "relative", paddingLeft: AXIS_X + 60 }}>
        {/* Self-drawing axis line. Sits in the gutter between the
            items and the left edge. We use a div with scaleY so it
            grows from top → bottom monotonically. */}
        <div
          style={{
            position: "absolute",
            left: AXIS_X,
            top: 14,
            bottom: 14,
            width: 4,
            background: COLORS.accentGradient,
            transformOrigin: "top center",
            transform: `scaleY(${totalAxisProgress})`,
            borderRadius: r(4),
            boxShadow: `0 0 18px ${glow(0.55)}`,
          }}
        />

        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 28,
          }}
        >
          {data.items.map((item, i) => {
            const delay = ITEM_DELAY_BASE + i * ITEM_DELAY_STEP;
            const dotColor =
              item.status === "none"
                ? COLORS.accent
                : statusColor(item.status);
            return (
              <div
                key={i}
                style={{
                  position: "relative",
                  display: "flex",
                  alignItems: "stretch",
                  gap: 32,
                }}
              >
                {/* Dot anchored to the axis. */}
                <span
                  style={{
                    ...popIn(frame, fps, delay),
                    position: "absolute",
                    left: -60 + AXIS_X + 2 - DOT_SIZE / 2,
                    top: 24,
                    width: DOT_SIZE,
                    height: DOT_SIZE,
                    borderRadius: "50%",
                    backgroundColor: dotColor,
                    border: `${border(4)}px solid ${COLORS.bg}`,
                    boxShadow: `0 0 18px ${lit(dotColor)}`,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: 22,
                    color: classic ? undefined : COLORS.bg,
                    transformOrigin: "center center",
                    zIndex: 2,
                  }}
                >
                  {item.emoji ?? ""}
                </span>

                <div
                  style={{
                    ...fadeUp(frame, fps, delay + 0.05),
                    ...GLASS_STYLE,
                    flex: 1,
                    borderRadius: r(24),
                    padding: "24px 32px",
                    borderLeft: `${border(6)}px solid ${dotColor}`,
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <span
                    style={{
                      // A status color is too light to read on paper. The dot and the edge show it.
                      color: paper ? COLORS.text : dotColor,
                      fontWeight: 900,
                      fontSize: 32,
                      letterSpacing: "1px",
                    }}
                  >
                    {item.time}
                  </span>
                  <span
                    style={{
                      color: COLORS.text,
                      fontWeight: 800,
                      fontSize: 42,
                      lineHeight: 1.2,
                    }}
                  >
                    {item.label}
                  </span>
                  {item.sub ? (
                    <span
                      style={{
                        color: COLORS.dim,
                        fontWeight: 500,
                        fontSize: 28,
                        lineHeight: 1.3,
                      }}
                    >
                      {item.sub}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};
