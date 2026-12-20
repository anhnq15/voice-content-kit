import React from "react";
import type { Caption } from "@remotion/captions";
import type { CSSProperties } from "react";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { TerminalData } from "../../schema";
import { PAPER, paperCanvas } from "../paperTheme";
import { useFocus } from "./PaperEvidence";

const headingStyle: CSSProperties = {
  position: "absolute", top: 245, left: 72, right: 72,
  fontSize: 58, fontWeight: 800, lineHeight: 1.17,
};
const windowStyle: CSSProperties = {
  position: "absolute", top: 475, left: 58, right: 58,
  border: `6px solid ${PAPER.ink}`, borderRadius: 26,
  overflow: "hidden", background: "#20252b", boxShadow: `14px 15px 0 ${PAPER.accent}`,
};
const barStyle: CSSProperties = {
  height: 76, display: "flex", alignItems: "center", gap: 13,
  paddingLeft: 28, background: "#343b42", borderBottom: "2px solid #555e67",
};
const bodyStyle: CSSProperties = {
  padding: "42px 33px 60px", minHeight: 375,
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 34, lineHeight: 1.58, overflowWrap: "anywhere", color: "#fdfdfc",
};
const sourceStyle: CSSProperties = {
  position: "absolute", left: 76, right: 76, bottom: 350,
  color: PAPER.muted, fontSize: 25,
};

const TerminalBar = () => (
  <div style={barStyle}>
    {["#ef4444", "#f59e0b", "#10b981"].map((color) => (
      <div key={color} style={{ width: 18, height: 18, borderRadius: "50%", background: color }} />
    ))}
    <span style={{ marginLeft: 24, fontSize: 25, color: "#fdfdfc" }}>Terminal</span>
  </div>
);

const TerminalBody: React.FC<{ data: TerminalData; accent: string; focusText?: string; captions?: Caption[]; startFrame?: number }> = ({ data, accent, focusText, captions, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const focused = useFocus(focusText, captions, startFrame);
  const chars = Math.floor(interpolate(frame, [fps * 0.25, fps * 1.7], [0, data.command.length], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  }));
  return (
    <div style={bodyStyle}>
      <div>
        <span style={{ color: accent }}>$ </span>{data.command.slice(0, chars)}
        <span style={{ color: accent, opacity: frame % 24 < 16 ? 1 : 0 }}>▌</span>
      </div>
      {(data.output ?? []).map((line, index) => {
        const opacity = interpolate(frame, [fps * (1.75 + index * 0.25), fps * (2.05 + index * 0.25)], [0, 1], {
          extrapolateLeft: "clamp", extrapolateRight: "clamp",
        });
        const highlighted = data.highlight === index + 1 && (!focusText || !captions?.length || focused);
        return <div key={`${index}-${line}`} style={{ opacity, color: highlighted ? accent : "#fdfdfc" }}>{line}</div>;
      })}
    </div>
  );
};

export const Terminal: React.FC<{ data: TerminalData; focusText?: string; captions?: Caption[]; startFrame?: number; sourceRef?: string }> = ({ data, focusText, captions, startFrame, sourceRef }) => (
  <AbsoluteFill style={paperCanvas}>
    <div style={headingStyle}>{data.heading}</div>
    <div style={windowStyle}>
      <TerminalBar />
      <TerminalBody data={data} accent={PAPER.accent} focusText={focusText} captions={captions} startFrame={startFrame} />
    </div>
    {(data.sourceLabel || sourceRef) && <div style={sourceStyle}>Nguồn: {data.sourceLabel || sourceRef}</div>}
  </AbsoluteFill>
);
