import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { ComparisonData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, pulseRing, useTheme } from "../theme";

const Row: React.FC<{
  title: string;
  points: string[];
  accent: string;
  delay: number;
  frame: number;
  fps: number;
}> = ({ title, points, accent, delay, frame, fps }) => {
  const { COLORS, GLASS_STYLE, r, border, fadeUp } = useTheme();
  return (
  <div
    style={{
      ...fadeUp(frame, fps, delay),
      ...GLASS_STYLE,
      width: "100%",
      borderLeft: `${border(12)}px solid ${accent}`,
      borderRadius: r(32),
      padding: "36px 44px",
      display: "flex",
      flexDirection: "column",
      gap: 16,
    }}
  >
    <div
      style={{
        color: accent,
        fontWeight: 900,
        fontSize: 44,
        lineHeight: 1.1,
      }}
    >
      {title}
    </div>
    <div
      style={{
        display: "grid",
        gridTemplateColumns: "1fr 1fr",
        gap: "12px 40px",
      }}
    >
      {points.map((p, i) => (
        <div
          key={i}
          style={{
            color: COLORS.text,
            fontWeight: 500,
            fontSize: 30,
            lineHeight: 1.25,
            display: "flex",
            gap: 10,
          }}
        >
          <span style={{ color: accent, flexShrink: 0 }}>•</span>
          <span>{p}</span>
        </div>
      ))}
    </div>
  </div>
  );
};

export const Comparison: React.FC<{
  data: ComparisonData;
}> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps = 30 } = useVideoConfig();
  const { COLORS, headingFont, bodyFont, border, tint, glow, fadeUp, popIn } = useTheme();

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 60,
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
          marginBottom: 60,
          textAlign: "center",
          lineHeight: 1.1,
          letterSpacing: "-1px",
        }}
      >
        {data.heading}
      </div>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 16,
          width: "100%",
          position: "relative",
        }}
      >
        <Row
          title={data.left.title}
          points={data.left.points}
          accent={COLORS.accent}
          delay={0.3}
          frame={frame}
          fps={fps}
        />

        <div
          style={{
            ...popIn(frame, fps, 0.5),
            zIndex: 10,
            background: COLORS.accentGradient,
            color: COLORS.onAccent,
            width: 100,
            height: 100,
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            fontSize: 44,
            fontWeight: 900,
            boxShadow: `0 0 40px ${glow(0.6)}`,
            border: `${border(4)}px solid ${tint(0.2)}`,
            margin: "-40px 0", // Overlap the cards for a cohesive look
            position: "relative",
            transformOrigin: "center center",
          }}
        >
          {/* Continuous pulse ring radiates outward — opt-in cinematic
              detail for the VS badge. Sits absolutely behind the badge
              text so it never affects layout. Period 1.6s gives ~2
              pulses per typical comparison window. */}
          <div
            style={{
              ...pulseRing(frame, fps, 0.8, 1.6),
              position: "absolute",
              inset: -8,
              borderRadius: "50%",
              border: `${border(3)}px solid ${COLORS.accent}`,
              pointerEvents: "none",
            }}
          />
          <span style={{ position: "relative" }}>VS</span>
        </div>

        <Row
          title={data.right.title}
          points={data.right.points}
          accent={COLORS.ok}
          delay={0.7}
          frame={frame}
          fps={fps}
        />
      </div>
    </AbsoluteFill>
  );
};
