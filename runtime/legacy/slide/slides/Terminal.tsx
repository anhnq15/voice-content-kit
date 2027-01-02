import React from "react";
import type { Caption } from "@remotion/captions";
import { AbsoluteFill, interpolate, useCurrentFrame, useVideoConfig } from "remotion";
import type { TerminalData } from "../../schema";
import { usePaper } from "../paperTheme";
import { SOURCE_TOP, useFocus } from "./PaperEvidence";

const TerminalBar = () => {
  const { PAPER: { terminal } } = usePaper();
  return <div style={{
    height: 76, display: "flex", alignItems: "center", gap: 13,
    paddingLeft: 28, background: terminal.bar, borderBottom: `2px solid ${terminal.edge}`,
  }}>
    {["#ef4444", "#f59e0b", "#10b981"].map((color) => (
      <div key={color} style={{ width: 18, height: 18, borderRadius: "50%", background: color }} />
    ))}
    <span style={{ marginLeft: 24, fontSize: 25, color: terminal.text }}>Terminal</span>
  </div>;
};

const TerminalBody: React.FC<{ data: TerminalData; focusText?: string; captions?: Caption[]; startFrame?: number }> = ({ data, focusText, captions, startFrame }) => {
  const { PAPER: { accent, terminal }, mono } = usePaper();
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const focused = useFocus(focusText, captions, startFrame);
  const chars = Math.floor(interpolate(frame, [fps * 0.25, fps * 1.7], [0, data.command.length], {
    extrapolateLeft: "clamp", extrapolateRight: "clamp",
  }));
  return (
    <div style={{
      padding: "42px 33px 60px", minHeight: 375, fontFamily: mono("ui-monospace, SFMono-Regular, Menlo, monospace"),
      fontSize: 34, lineHeight: 1.58, overflowWrap: "anywhere", color: terminal.text,
    }}>
      <div data-motion="typed">
        <span style={{ color: accent }}>$ </span>{data.command.slice(0, chars)}
        <span style={{ color: accent, opacity: frame % 24 < 16 ? 1 : 0 }}>▌</span>
      </div>
      {(data.output ?? []).map((line, index) => {
        const opacity = interpolate(frame, [fps * (1.75 + index * 0.25), fps * (2.05 + index * 0.25)], [0, 1], {
          extrapolateLeft: "clamp", extrapolateRight: "clamp",
        });
        const highlighted = data.highlight === index + 1 && (!focusText || !captions?.length || focused);
        return <div key={`${index}-${line}`} style={{ opacity, color: highlighted ? accent : terminal.text }}>{line}</div>;
      })}
    </div>
  );
};

export const Terminal: React.FC<{ data: TerminalData; focusText?: string; captions?: Caption[]; startFrame?: number; sourceRef?: string }> = ({ data, focusText, captions, startFrame, sourceRef }) => {
  const { PAPER, paperCanvas, paperCard, headingFont } = usePaper();
  return <AbsoluteFill style={paperCanvas}>
    <div style={{
      position: "absolute", top: 245, left: 72, right: 72, fontFamily: headingFont,
      fontSize: 58, fontWeight: 800, lineHeight: 1.17,
    }}>{data.heading}</div>
    <div style={{
      position: "absolute", top: 475, left: 58, right: 58, overflow: "hidden",
      ...paperCard({ width: 6, radius: 26, shadow: [14, 15] }), background: PAPER.terminal.background,
    }}>
      <TerminalBar />
      <TerminalBody data={data} focusText={focusText} captions={captions} startFrame={startFrame} />
    </div>
    {(data.sourceLabel || sourceRef) && <div data-slide-source style={{ position: "absolute", left: 76, right: 76, top: SOURCE_TOP, color: PAPER.muted, fontSize: 25 }}>Nguồn: {data.sourceLabel || sourceRef}</div>}
  </AbsoluteFill>;
};
