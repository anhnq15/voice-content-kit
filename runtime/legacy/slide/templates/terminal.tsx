import React from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { TitleData } from "../../schema";
import { CONTENT_BOTTOM_SAFE } from "../theme";
import type { SlideTemplate } from "./types";
import { Chip, Eyebrow, PlainFrame, TerminalFrame, useHeroTheme } from "./kit";

const Hero: React.FC<{ data: TitleData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens: { overrides: { terminal: colors } }, MONO, silverTitle, bodyFont, fadeUp } = useHeroTheme();
  const cmd = data.command ?? "npx run";
  const okLine = [data.stars && `${data.stars}★`, ...(data.badges?.map((b) => b.text) ?? [])].filter(Boolean).join(" · ");
  return (
    <AbsoluteFill style={{ fontFamily: bodyFont, padding: 70, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: "center" }}>
      <div style={fadeUp(frame, fps, 0)}>
        <TerminalFrame label={data.repoPath ? `~/${data.repoPath.split("/").slice(-1)[0]}` : "~/repo"}>
          <div style={{ fontFamily: MONO, display: "flex", flexDirection: "column", gap: 22, fontSize: 34 }}>
            <div style={{ color: colors.text }}><span style={{ color: colors.prompt }}>$</span> {cmd}</div>
            {okLine ? <div style={{ color: colors.ok }}>✓ {okLine}</div> : null}
            <div data-slide-el="heading" style={{ ...silverTitle(colors.title), fontSize: 76, marginTop: 10 }}>{data.heading}</div>
            {data.subheading ? <div style={{ color: colors.comment }}># {data.subheading}</div> : null}
          </div>
        </TerminalFrame>
      </div>
    </AbsoluteFill>
  );
};

export const terminal: SlideTemplate = {
  key: "terminal",
  Frame: ({ children }) => <PlainFrame>{children}</PlainFrame>,
  Eyebrow,
  Chip,
  Hero,
};
