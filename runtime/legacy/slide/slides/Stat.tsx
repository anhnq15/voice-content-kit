import React from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { SlideTheme, StatData } from "../../schema";
import { fontFamily } from "../fonts";
import {
  COLORS,
  CONTENT_BOTTOM_SAFE,
  fadeUp,
  formatStatNumber,
  popIn,
  pulseRing,
  slideAccent,
} from "../theme";

// ────────────────────────────────────────────────────────────────────
// Stat slide — one giant number that counts up from 0 to `value` over
// the first ~1.4s, with an optional tag pill above and a label/sub
// pair below. Uses the brand accent (orange) for the number, tag, and halo.
//
// The number is sized by digit count: short numbers (3–4 chars) get
// the dramatic 360px treatment; longer ones (e.g. 1,000,000) shrink
// progressively so they never wrap.
// ────────────────────────────────────────────────────────────────────

const COUNT_DURATION_SEC = 1.2;

export const Stat: React.FC<{ data: StatData; theme?: SlideTheme }> = ({
  data,
  theme,
}) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const accent = slideAccent(theme);

  // Spring-driven counter — overshoots slightly then settles, which
  // reads punchier than linear interpolation.
  const progress = spring({
    frame: frame - Math.round(0.3 * fps),
    fps,
    config: { damping: 18, stiffness: 90, mass: 1 },
    durationInFrames: Math.round(COUNT_DURATION_SEC * fps),
  });
  const animated = progress * data.value;
  const formatted = formatStatNumber(animated, data.value);

  // Pick a font size that keeps the full number on one line. The
  // safe area is ~960px wide (1080 - 60×2 padding); we measure by
  // visible char count of the formatted full target plus prefix/unit.
  const displayLength =
    (data.prefix?.length ?? 0) +
    formatStatNumber(data.value, data.value).length +
    (data.unit?.length ?? 0);
  const numberFontSize =
    displayLength <= 4
      ? 360
      : displayLength <= 6
        ? 280
        : displayLength <= 9
          ? 220
          : 170;

  return (
    <AbsoluteFill
      style={{
        fontFamily,
        padding: 70,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
        alignItems: "center",
        textAlign: "center",
      }}
    >
      {data.tag ? (
        <div
          style={{
            ...popIn(frame, fps, 0),
            display: "inline-flex",
            alignItems: "center",
            padding: "12px 28px",
            borderRadius: 999,
            backgroundColor: `rgba(${accent.accentRgb}, 0.15)`,
            border: `2px solid rgb(${accent.accentRgb})`,
            color: COLORS.text,
            fontWeight: 900,
            fontSize: 32,
            letterSpacing: "3px",
            textTransform: "uppercase",
            marginBottom: 36,
            transformOrigin: "center center",
            boxShadow: `0 0 32px rgba(${accent.accentRgb}, 0.45)`,
          }}
        >
          {data.tag}
        </div>
      ) : null}

      <div
        style={{
          position: "relative",
          display: "flex",
          flexWrap: "nowrap",
          alignItems: "baseline",
          justifyContent: "center",
          gap: 14,
          maxWidth: "100%",
          whiteSpace: "nowrap",
          // Soft halo behind the number so it lifts off the bg.
          filter: `drop-shadow(0 12px 50px rgba(${accent.accentRgb}, 0.55))`,
        }}
      >
        {/* Pulse ring sitting behind the number. Continuous swell so the
            number feels "alive" the whole time it's on screen. */}
        <div
          style={{
            ...pulseRing(frame, fps, 0.6, 1.8),
            position: "absolute",
            inset: -40,
            borderRadius: "50%",
            border: `4px solid rgba(${accent.accentRgb}, 0.5)`,
            pointerEvents: "none",
          }}
        />
        {data.prefix ? (
          <span
            style={{
              fontWeight: 900,
              fontSize: numberFontSize * 0.55,
              color: COLORS.text,
              opacity: 0.9,
              lineHeight: 1,
              whiteSpace: "nowrap",
            }}
          >
            {data.prefix}
          </span>
        ) : null}
        <span
          style={{
            fontWeight: 900,
            fontSize: numberFontSize,
            lineHeight: 1,
            background: accent.accentGradient,
            WebkitBackgroundClip: "text",
            backgroundClip: "text",
            color: "transparent",
            letterSpacing: "-4px",
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
          }}
        >
          {formatted}
        </span>
        {data.unit ? (
          <span
            style={{
              fontWeight: 900,
              fontSize: numberFontSize * 0.45,
              color: COLORS.text,
              opacity: 0.9,
              lineHeight: 1,
              whiteSpace: "nowrap",
            }}
          >
            {data.unit}
          </span>
        ) : null}
      </div>

      {data.label ? (
        <div
          style={{
            ...fadeUp(frame, fps, 0.5),
            color: COLORS.text,
            fontWeight: 800,
            fontSize: 56,
            marginTop: 48,
            lineHeight: 1.2,
            letterSpacing: "-0.5px",
            maxWidth: "92%",
          }}
        >
          {data.label}
        </div>
      ) : null}
      {data.sub ? (
        <div
          style={{
            ...fadeUp(frame, fps, 0.65),
            color: COLORS.dim,
            fontWeight: 500,
            fontSize: 34,
            marginTop: 20,
            lineHeight: 1.3,
            maxWidth: "85%",
          }}
        >
          {data.sub}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};
