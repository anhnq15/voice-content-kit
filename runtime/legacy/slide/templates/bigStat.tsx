import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { TitleData } from "../../schema";
import { CONTENT_BOTTOM_SAFE } from "../theme";
import type { SlideTemplate } from "./types";
import { Chip, Eyebrow, PlainFrame, useHeroTheme } from "./kit";

const Hero: React.FC<{ data: TitleData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens: { overrides: { hero } }, COLORS, MONO, silverTitle, headingFont, bodyFont, glow, fadeUp, popIn } = useHeroTheme();
  const stat = data.stat ?? (data.stars ? { value: data.stars, unit: "★", label: "sao GitHub" } : undefined);
  return (
    <AbsoluteFill style={{ fontFamily: bodyFont, padding: 90, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: "center", gap: 28 }}>
      {data.eyebrow ? <div style={popIn(frame, fps, 0)}><Eyebrow>{data.eyebrow}</Eyebrow></div> : null}
      {stat ? (
        <div style={{ ...fadeUp(frame, fps, 0.15) }}>
          <span style={{ fontFamily: headingFont, fontSize: 240, fontWeight: 900, color: COLORS.accent, lineHeight: 0.82, letterSpacing: "-8px", filter: `drop-shadow(0 0 50px ${glow(0.4)})` }}>
            {stat.value}
          </span>
          {stat.unit ? <span style={{ fontFamily: headingFont, fontSize: 90, fontWeight: 900, color: COLORS.accent }}>{stat.unit}</span> : null}
          {stat.label ? <div style={{ fontFamily: MONO, fontSize: 32, color: hero.muted, letterSpacing: 2, textTransform: "uppercase", marginTop: 8 }}>{stat.label}</div> : null}
        </div>
      ) : null}
      <div data-slide-el="heading" style={{ ...silverTitle(), fontSize: 78, ...fadeUp(frame, fps, 0.3) }}>{data.heading}</div>
      {data.badges?.length ? (
        <div style={{ display: "flex", gap: 14, flexWrap: "wrap", ...fadeUp(frame, fps, 0.45) }}>
          {data.badges.map((b, i) => <Chip key={i} variant={b.variant}>{b.text}</Chip>)}
        </div>
      ) : null}
    </AbsoluteFill>
  );
};

export const bigStat: SlideTemplate = {
  key: "big-stat",
  Frame: ({ children }) => <PlainFrame>{children}</PlainFrame>,
  Eyebrow,
  Chip,
  Hero,
};
