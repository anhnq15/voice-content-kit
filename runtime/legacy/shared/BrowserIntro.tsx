import React from "react";
import {
  AbsoluteFill,
  IFrame,
  Img,
  interpolate,
  spring,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { BrowserIntroConfig } from "../schema";

type BrowserIntroTheme = "repo" | "stat" | "terminal";

const THEME = {
  repo: {
    bg: "#080B16",
    panel: "#11182B",
    chrome: "#19233A",
    accent: "#8B5CF6",
    text: "#F8FAFC",
    muted: "#94A3B8",
  },
  stat: {
    bg: "#140A0A",
    panel: "#211111",
    chrome: "#311918",
    accent: "#F97316",
    text: "#FFF7ED",
    muted: "#D6A68E",
  },
  terminal: {
    bg: "#030A08",
    panel: "#07130F",
    chrome: "#0C2018",
    accent: "#34D399",
    text: "#ECFDF5",
    muted: "#86A99C",
  },
} satisfies Record<BrowserIntroTheme, Record<string, string>>;

export const browserIntroTheme = (theme: string): BrowserIntroTheme => {
  if (theme === "big-stat" || theme === "stat") return "stat";
  if (theme === "terminal") return "terminal";
  return "repo";
};

export const browserIntroFrames = (
  intro: BrowserIntroConfig | undefined,
  fps: number,
): number => (intro ? Math.max(1, Math.round(intro.durationSeconds * fps)) : 0);

export const typedUrlAtFrame = (
  url: string,
  frame: number,
  durationInFrames: number,
): string => {
  const progress = interpolate(
    frame,
    [durationInFrames * 0.14, durationInFrames * 0.4],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  return url.slice(0, Math.floor(url.length * progress));
};

export const browserPageReadyAtFrame = (
  frame: number,
  durationInFrames: number,
): boolean => frame >= Math.ceil(durationInFrames * 0.4);

const pageSource = (page: string): string =>
  /^https?:\/\//.test(page) ? page : staticFile(page);

const LoadingPreview: React.FC<{
  intro: BrowserIntroConfig;
}> = ({ intro }) => {
  if (!intro.loadingPage) return null;
  return (
    <AbsoluteFill style={{ backgroundColor: "#000000" }}>
      <Img
        src={pageSource(intro.loadingPage)}
        style={{ height: "100%", objectFit: "contain", width: "100%" }}
      />
    </AbsoluteFill>
  );
};

const PagePreview: React.FC<{
  intro: BrowserIntroConfig;
  theme: BrowserIntroTheme;
}> = ({ intro, theme }) => {
  const palette = THEME[theme];
  if (intro.page) {
    const src = pageSource(intro.page);
    const isHtml = /\.html?(?:[?#].*)?$/i.test(intro.page);
      const cameraStyle = {
        height: "100%",
        left: 0,
        position: "absolute" as const,
        top: 0,
        width: "100%",
    };
    return isHtml ? (
      <IFrame src={src} style={{ ...cameraStyle, border: 0 }} />
    ) : (
      <Img
        src={src}
        style={{
          ...cameraStyle,
          backgroundColor: "#FFFFFF",
          objectFit: "cover",
          objectPosition: "top left",
        }}
      />
    );
  }

  const host = new URL(intro.url).hostname.replace(/^www\./, "");
  return (
    <AbsoluteFill
      style={{
        alignItems: "center",
        background: `radial-gradient(circle at 75% 20%, ${palette.accent}33, transparent 42%), ${palette.panel}`,
        color: palette.text,
        display: "flex",
        justifyContent: "center",
          padding: 70,
      }}
    >
      <div style={{ maxWidth: 720, textAlign: "center" }}>
        <div style={{ color: palette.accent, fontSize: 28, fontWeight: 800 }}>
          {host.toUpperCase()}
        </div>
        <div
          style={{
            fontSize: 68,
            fontWeight: 900,
            lineHeight: 1.05,
            marginTop: 24,
          }}
        >
          {intro.title ?? host}
        </div>
        <div style={{ color: palette.muted, fontSize: 26, marginTop: 26 }}>
          Đang tải trang giới thiệu…
        </div>
      </div>
    </AbsoluteFill>
  );
};

export const BrowserIntro: React.FC<{
  intro: BrowserIntroConfig;
  theme: string;
  durationInFrames: number;
}> = ({ intro, theme: rawTheme, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const theme = browserIntroTheme(rawTheme);
  const palette = THEME[theme];
  const open = spring({
    frame,
    fps,
    config: { damping: 18, stiffness: 120, mass: 0.8 },
    durationInFrames: Math.max(12, Math.round(durationInFrames * 0.25)),
  });
  const openProgress = Math.min(1, open);
  const typedUrl = typedUrlAtFrame(intro.url, frame, durationInFrames);
  const exit = interpolate(
    frame,
    [durationInFrames * 0.96, durationInFrames],
    [1, 0],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const loadProgress = interpolate(
    frame,
    [durationInFrames * 0.36, durationInFrames * 0.46],
    [0, 100],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const pageReady = browserPageReadyAtFrame(frame, durationInFrames);

  return (
    <AbsoluteFill
      style={{
        background: `radial-gradient(circle at 50% 50%, ${palette.accent}22, transparent 70%), ${palette.bg}`,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        opacity: exit,
      }}
    >
      <div
        style={{
          background: palette.panel,
          height: 1344,
          width: 1000,
          borderRadius: 32,
          boxShadow: `0 30px 80px rgba(0,0,0,0.65), 0 0 40px ${palette.accent}22`,
          border: `1.5px solid ${palette.accent}44`,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          position: "relative",
          transform: `translateY(${(1 - openProgress) * 70}px) scale(${0.96 + openProgress * 0.04})`,
          transformOrigin: "center",
        }}
      >
        <div
          style={{
            alignItems: "center",
            background: palette.chrome,
            display: "flex",
            gap: 18,
            height: 110,
            padding: "0 24px",
          }}
        >
          <div style={{ display: "flex", gap: 12 }}>
            {["#FF5F57", "#FEBB2E", "#28C840"].map((color) => (
              <div
                key={color}
                style={{
                  background: color,
                  borderRadius: 99,
                  height: 18,
                  width: 18,
                }}
              />
            ))}
          </div>
          <div
            style={{
              alignItems: "center",
              background: `${palette.bg}CC`,
              border: `1px solid ${palette.accent}44`,
              borderRadius: 16,
              color: palette.text,
              display: "flex",
              flex: 1,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
              fontSize: 22,
              height: 56,
              overflow: "hidden",
              padding: "0 20px",
              whiteSpace: "nowrap",
            }}
          >
            {intro.favicon ? (
              <Img
                src={pageSource(intro.favicon)}
                style={{
                  height: 24,
                  marginRight: 10,
                  objectFit: "contain",
                  width: 24,
                }}
              />
            ) : (
              <span style={{ color: palette.accent, marginRight: 10 }}>●</span>
            )}
            {typedUrl}
            {frame < durationInFrames * 0.4 ? (
              <span
                style={{
                  background: palette.accent,
                  height: 26,
                  marginLeft: 4,
                  width: 3,
                }}
              />
            ) : null}
          </div>
        </div>
        <div style={{ height: 4, background: `${palette.accent}22` }}>
          <div
            style={{
              background: palette.accent,
              height: "100%",
              width: `${loadProgress}%`,
            }}
          />
        </div>
        <div style={{ flex: 1, overflow: "hidden", position: "relative" }}>
          {pageReady ? (
            <PagePreview intro={intro} theme={theme} />
          ) : (
            <LoadingPreview intro={intro} />
          )}
          {pageReady &&
          (intro.stars != null || intro.forks != null || intro.title) ? (
            <div
              style={{
                position: "absolute",
                bottom: 40,
                left: "50%",
                transform: `translateX(-50%) translateY(${
                  (1 -
                    Math.min(
                      1,
                      Math.max(0, (frame - durationInFrames * 0.4) / 10),
                    )) *
                  30
                }px)`,
                opacity: Math.min(
                  1,
                  Math.max(0, (frame - durationInFrames * 0.4) / 8),
                ),
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: 10,
                padding: "16px 32px",
                borderRadius: 20,
                background: "rgba(15, 23, 42, 0.92)",
                backdropFilter: "blur(20px)",
                WebkitBackdropFilter: "blur(20px)",
                border: `1.5px solid ${palette.accent}88`,
                color: palette.text,
                boxShadow:
                  "0 20px 50px rgba(0,0,0,0.6), 0 0 30px " +
                  palette.accent +
                  "33",
                zIndex: 60,
                minWidth: 380,
                textAlign: "center",
              }}
            >
              {intro.title ? (
                <div
                  style={{
                    fontSize: 22,
                    fontWeight: 800,
                    color: palette.accent,
                    letterSpacing: 0.5,
                  }}
                >
                  {intro.title}
                </div>
              ) : null}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 18,
                  fontSize: 26,
                  fontWeight: 800,
                }}
              >
                {intro.stars != null ? (
                  <div
                    style={{ display: "flex", alignItems: "center", gap: 8 }}
                  >
                    <svg
                      width="26"
                      height="26"
                      viewBox="0 0 24 24"
                      fill="#FBBF24"
                    >
                      <path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z" />
                    </svg>
                    <span>{intro.stars} stars</span>
                  </div>
                ) : null}
                {intro.stars != null && intro.forks != null ? (
                  <div
                    style={{
                      width: 2,
                      height: 24,
                      background: `${palette.muted}66`,
                    }}
                  />
                ) : null}
                {intro.forks != null ? (
                  <div
                    style={{ display: "flex", alignItems: "center", gap: 8 }}
                  >
                    <svg
                      width="24"
                      height="24"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke={palette.accent}
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="18" r="3" />
                      <circle cx="6" cy="6" r="3" />
                      <circle cx="18" cy="6" r="3" />
                      <path d="M18 9v1a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V9" />
                      <path d="M12 12v3" />
                    </svg>
                    <span>{intro.forks} forks</span>
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  );
};
