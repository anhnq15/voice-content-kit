import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { TitleData } from "../../schema";
import { fontFamily } from "../fonts";
import { CONTENT_BOTTOM_SAFE, fadeUp } from "../theme";
import type { SlideTemplate } from "./types";
import { Chip, Eyebrow, MONO, PlainFrame, TerminalFrame, silverTitle } from "./kit";

const Hero: React.FC<{ data: TitleData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const cmd = data.command ?? "npx run";
  const okLine = [data.stars && `${data.stars}★`, ...(data.badges?.map((b) => b.text) ?? [])].filter(Boolean).join(" · ");
  return (
    <AbsoluteFill style={{ fontFamily, padding: 70, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: "center" }}>
      <div style={fadeUp(frame, fps, 0)}>
        <TerminalFrame label={data.repoPath ? `~/${data.repoPath.split("/").slice(-1)[0]}` : "~/repo"}>
          <div style={{ fontFamily: MONO, display: "flex", flexDirection: "column", gap: 22, fontSize: 34 }}>
            <div style={{ color: "#CDD6E3" }}><span style={{ color: "#5EEAD4" }}>$</span> {cmd}</div>
            {okLine ? <div style={{ color: "#6EE7B7" }}>✓ {okLine}</div> : null}
            <div data-slide-el="heading" style={{ ...silverTitle, fontFamily, fontSize: 76, marginTop: 10 }}>{data.heading}</div>
            {data.subheading ? <div style={{ color: "#7E8696" }}># {data.subheading}</div> : null}
          </div>
        </TerminalFrame>
      </div>
    </AbsoluteFill>
  );
};

export const terminal: SlideTemplate = {
  key: "terminal",
  titleStyle: { fontFamily, ...silverTitle, fontSize: 76 },
  bodyStyle: { fontFamily: MONO, color: "#CDD6E3", fontWeight: 700, fontSize: 34, lineHeight: 1.3 },
  accent: "#2DD4BF",
  accentRgb: "45, 212, 191",
  Frame: ({ children }) => <PlainFrame>{children}</PlainFrame>,
  Eyebrow,
  Chip,
  Hero,
};
