import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { TitleData } from "../../schema";
import { fontFamily } from "../fonts";
import { CONTENT_BOTTOM_SAFE, fadeUp, popIn } from "../theme";
import type { SlideTemplate } from "./types";
import { Chip, Eyebrow, MONO, PlainFrame, silverTitle } from "./kit";

const Hero: React.FC<{ data: TitleData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const stat = data.stat ?? (data.stars ? { value: data.stars, unit: "★", label: "sao GitHub" } : undefined);
  return (
    <AbsoluteFill style={{ fontFamily, padding: 90, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: "center", gap: 28 }}>
      {data.eyebrow ? <div style={popIn(frame, fps, 0)}><Eyebrow>{data.eyebrow}</Eyebrow></div> : null}
      {stat ? (
        <div style={{ ...fadeUp(frame, fps, 0.15) }}>
          <span style={{ fontSize: 240, fontWeight: 900, color: "#FF7A2F", lineHeight: 0.82, letterSpacing: "-8px", filter: "drop-shadow(0 0 50px rgba(255,122,47,0.4))" }}>
            {stat.value}
          </span>
          {stat.unit ? <span style={{ fontSize: 90, fontWeight: 900, color: "#FF7A2F" }}>{stat.unit}</span> : null}
          {stat.label ? <div style={{ fontFamily: MONO, fontSize: 32, color: "#9AA3B2", letterSpacing: 2, textTransform: "uppercase", marginTop: 8 }}>{stat.label}</div> : null}
        </div>
      ) : null}
      <div data-slide-el="heading" style={{ ...silverTitle, fontSize: 78, ...fadeUp(frame, fps, 0.3) }}>{data.heading}</div>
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
  titleStyle: { fontFamily, ...silverTitle, fontSize: 78 },
  bodyStyle: { fontFamily, color: "#9AA3B2", fontWeight: 500, fontSize: 40, lineHeight: 1.35 },
  accent: "#FF7A2F",
  accentRgb: "255, 122, 47",
  Frame: ({ children }) => <PlainFrame>{children}</PlainFrame>,
  Eyebrow,
  Chip,
  Hero,
};
