import React from "react";
import {
  AbsoluteFill,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { TitleData } from "../../schema";
import { fontFamily } from "../fonts";
import { CONTENT_BOTTOM_SAFE, fadeUp } from "../theme";
import type { SlideTemplate } from "./types";
import { CardFrame, Chip, Eyebrow, MONO, PlainFrame, silverTitle } from "./kit";

const GitHubMark: React.FC<{ progress: number }> = ({ progress }) => {
  const rotate = interpolate(progress, [0, 1], [-12, 0]);
  return (
    <div
      style={{
        width: 150,
        height: 150,
        borderRadius: 999,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background:
          "radial-gradient(circle at 36% 28%, #FFFFFF 0%, #D8DEE9 38%, #8B95A7 100%)",
        boxShadow: `0 0 ${30 + progress * 45}px rgba(255,255,255,${0.12 + progress * 0.22}), 0 24px 70px rgba(0,0,0,0.48)`,
        transform: `scale(${progress}) rotate(${rotate}deg)`,
      }}
    >
      <svg
        aria-label="GitHub"
        viewBox="0 0 16 16"
        width="104"
        height="104"
        fill="#0D1117"
      >
        <path d="M8 0C3.58 0 0 3.64 0 8.13c0 3.59 2.29 6.64 5.47 7.71.4.08.55-.18.55-.39 0-.19-.01-.84-.01-1.53-2.01.38-2.53-.5-2.69-.96-.09-.23-.48-.96-.82-1.15-.28-.15-.68-.53-.01-.54.63-.01 1.08.59 1.23.83.72 1.23 1.87.88 2.33.67.07-.53.28-.88.51-1.08-1.78-.21-3.64-.91-3.64-4.01 0-.89.31-1.62.82-2.19-.08-.21-.36-1.04.08-2.16 0 0 .67-.22 2.2.84A7.42 7.42 0 0 1 8 3.9c.68 0 1.36.09 2 .27 1.53-1.06 2.2-.84 2.2-.84.44 1.12.16 1.95.08 2.16.51.57.82 1.3.82 2.19 0 3.11-1.87 3.8-3.65 4.01.29.25.54.74.54 1.51 0 1.09-.01 1.97-.01 2.25 0 .21.15.47.55.39A8.13 8.13 0 0 0 16 8.13C16 3.64 12.42 0 8 0Z" />
      </svg>
    </div>
  );
};

const Hero: React.FC<{ data: TitleData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const logoProgress = spring({
    frame,
    fps,
    config: { damping: 11, stiffness: 150, mass: 0.75 },
    durationInFrames: Math.round(fps * 0.75),
  });
  return (
    <AbsoluteFill style={{ fontFamily, padding: 90, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: "center" }}>
      <div>
        <CardFrame>
          {data.repoPath ? (
            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 24,
                marginBottom: 38,
              }}
            >
              <GitHubMark progress={logoProgress} />
              <div
                data-slide-el="repo"
                style={{
                  ...fadeUp(frame, fps, 0.22),
                  fontFamily: MONO,
                  fontSize: 38,
                  fontWeight: 800,
                  color: "#F4F7FB",
                  letterSpacing: -1,
                  textAlign: "center",
                  textShadow: "0 0 26px rgba(255,255,255,0.22)",
                }}
              >
                {data.repoPath}
              </div>
            </div>
          ) : null}
          <div data-slide-el="heading" style={{ ...silverTitle, fontSize: 84, marginBottom: 26, ...fadeUp(frame, fps, data.repoPath ? 0.46 : 0) }}>{data.heading}</div>
          {data.subheading ? (
            <div style={{ fontSize: 38, color: "#9AA3B2", lineHeight: 1.35, marginBottom: 26, ...fadeUp(frame, fps, data.repoPath ? 0.58 : 0.15) }}>{data.subheading}</div>
          ) : null}
          <div data-slide-el="stats" style={{ fontFamily: MONO, display: "flex", gap: 36, fontSize: 34, fontWeight: 700, color: "#CDD6E3", marginBottom: 28, ...fadeUp(frame, fps, data.repoPath ? 0.68 : 0.3) }}>
            {data.language ? <span><span style={{ color: "#3B82F6" }}>●</span> {data.language}</span> : null}
            {data.stars ? <span style={{ color: "#FFD479" }}>★ {data.stars}</span> : null}
            {data.forks ? <span style={{ color: "#9AA3B2" }}>⑂ {data.forks}</span> : null}
          </div>
          {data.badges?.length ? (
            <div style={{ display: "flex", gap: 14, flexWrap: "wrap", ...fadeUp(frame, fps, data.repoPath ? 0.78 : 0.42) }}>
              {data.badges.map((b, i) => <Chip key={i} variant={b.variant}>{b.text}</Chip>)}
            </div>
          ) : null}
        </CardFrame>
      </div>
    </AbsoluteFill>
  );
};

export const repoCard: SlideTemplate = {
  key: "repo-card",
  titleStyle: { fontFamily, ...silverTitle, fontSize: 84 },
  bodyStyle: { fontFamily, color: "#9AA3B2", fontWeight: 500, fontSize: 40, lineHeight: 1.35 },
  accent: "#FF7A2F",
  accentRgb: "255, 122, 47",
  Frame: ({ children }) => <PlainFrame>{children}</PlainFrame>,
  Eyebrow,
  Chip,
  Hero,
};
