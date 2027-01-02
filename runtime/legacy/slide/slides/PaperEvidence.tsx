import type { Caption } from "@remotion/captions";
import React from "react";
import { AbsoluteFill, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { ChartData, CodeData, ImageData, StatData } from "../../schema";
import { alpha } from "../../../visual-style.mjs";
import { usePaper } from "../paperTheme";

/** The parts the four evidence scenes share, in the visual style of the run. */
const useEvidence = () => {
  const paper = usePaper();
  return {
    ...paper,
    shell: { ...paper.paperCanvas, padding: "265px 72px 300px" } as React.CSSProperties,
    heading: { fontFamily: paper.headingFont, fontSize: 58, lineHeight: 1.15, fontWeight: 850, marginBottom: 70 } as React.CSSProperties,
    card: (focused = false): React.CSSProperties => ({ ...paper.paperCard({ width: 5, radius: 24, shadow: [12, 12], focused }), padding: 34 }),
  };
};

export const useFocus = (focusText?: string, captions?: Caption[], startFrame = 0) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  if (!focusText) return false;
  if (!captions?.length) return true;
  const words = focusText.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const ms = ((startFrame + frame) / fps) * 1000;
  return captions.some((caption) => caption.startMs <= ms && ms <= caption.endMs + 350 &&
    words.some((word) => word.length >= 3 && caption.text.toLocaleLowerCase().includes(word)));
};

export type EvidenceProps = { sourceRef?: string; focusText?: string; captions?: Caption[]; startFrame?: number };
// Just under the narration caption, which ends 360 px above the bottom.
export const SOURCE_TOP = 1580;
const Source: React.FC<{ value?: string }> = ({ value }) => {
  const { PAPER } = usePaper();
  return value ? <div data-slide-source style={{ position: "absolute", left: 76, top: SOURCE_TOP, color: PAPER.muted, fontSize: 25, maxWidth: 900 }}>Nguồn: {value}</div> : null;
};

export const PaperCode: React.FC<{ data: CodeData } & EvidenceProps> = ({ data, sourceRef, focusText, captions, startFrame }) => {
  const { PAPER, shell, heading, card, mono } = useEvidence();
  const frame = useCurrentFrame();
  const focused = useFocus(focusText, captions, startFrame);
  return <AbsoluteFill style={shell}>
    <div style={heading}>{data.heading || "Mã nguồn"}</div>
    <div style={{ ...card(), background: PAPER.code.background, color: PAPER.code.text, fontFamily: mono("ui-monospace, Menlo, monospace"), fontSize: 31, lineHeight: 1.55, overflowWrap: "anywhere" }}>
      {data.filename && <div style={{ color: PAPER.accent, fontSize: 26, marginBottom: 25 }}>{data.filename}</div>}
      {data.lines.map((line, index) => {
        const visible = interpolate(frame, [6 + index * 5, 16 + index * 5], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
        const marked = data.highlight?.includes(index + 1);
        return <div key={index} style={{ opacity: visible * (data.highlight?.length && !marked ? 0.55 : 1), background: marked && focused ? alpha(PAPER.accent, 0.22) : undefined, borderLeft: marked ? `4px solid ${PAPER.accent}` : "4px solid transparent", paddingLeft: 12, whiteSpace: "pre-wrap" }}><span style={{ color: PAPER.code.gutter, marginRight: 25 }}>{index + 1}</span>{line}</div>;
      })}
    </div>
    <Source value={sourceRef} />
  </AbsoluteFill>;
};

export const PaperImage: React.FC<{ data: ImageData } & EvidenceProps> = ({ data, sourceRef, focusText, captions, startFrame }) => {
  const { shell, heading, card } = useEvidence();
  const focused = useFocus(focusText, captions, startFrame);
  return <AbsoluteFill style={shell}>
    <div style={heading}>{data.heading || "Ảnh nguồn"}</div>
    <div style={{ ...card(focused), height: 900, padding: 20 }}>
      <Img src={staticFile(data.src)} style={{ width: "100%", height: "100%", objectFit: data.fit === "cover-top" ? "cover" : "contain", objectPosition: "top center" }} />
    </div>
    <Source value={sourceRef} />
  </AbsoluteFill>;
};

export const PaperStat: React.FC<{ data: StatData } & EvidenceProps> = ({ data, sourceRef, focusText, captions, startFrame }) => {
  const { PAPER, shell, heading, card, headingFont } = useEvidence();
  const focused = useFocus(focusText, captions, startFrame);
  const frame = useCurrentFrame();
  const progress = interpolate(frame, [8, 42], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  const display = Number.isInteger(data.value) ? Math.round(data.value * progress) : Number((data.value * progress).toFixed(2));
  const size = String(data.value).length <= 6 ? 170 : String(data.value).length <= 9 ? 120 : 85;
  return <AbsoluteFill style={shell}>
    <div style={heading}>{data.tag || data.label || "Số liệu"}</div>
    <div style={{ ...card(focused), textAlign: "center", padding: "105px 30px" }}>
      <div style={{ fontFamily: headingFont, color: PAPER.accent, fontSize: size, fontWeight: 900, whiteSpace: "nowrap" }}>{data.prefix}{display.toLocaleString()}{data.unit}</div>
      {data.label && <div style={{ fontSize: 48, fontWeight: 800, marginTop: 30 }}>{data.label}</div>}
      {data.sub && <div style={{ fontSize: 30, color: PAPER.muted, marginTop: 30 }}>{data.sub}</div>}
    </div>
    <Source value={sourceRef} />
  </AbsoluteFill>;
};

export const PaperChart: React.FC<{ data: ChartData } & EvidenceProps> = ({ data, sourceRef, focusText, captions, startFrame }) => {
  const { PAPER, shell, heading, card, r } = useEvidence();
  const focused = useFocus(focusText, captions, startFrame);
  const frame = useCurrentFrame();
  const max = Math.max(...data.items.map((item) => Math.abs(item.value)), 1);
  const visible = interpolate(frame, [8, 42], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp" });
  return <AbsoluteFill style={shell}>
    <div style={heading}>{data.heading}</div>
    <div style={{ ...card(), display: "flex", flexDirection: "column", gap: 35 }}>
      {data.items.map((item, index) => <div key={index}>
        <div style={{ display: "flex", justifyContent: "space-between", fontSize: 33, fontWeight: 700, marginBottom: 10 }}><span>{item.label}</span><span>{item.value.toLocaleString("en-US")}{data.unit}</span></div>
        <div style={{ height: 48, borderRadius: r(8), background: PAPER.track, overflow: "hidden" }}><div style={{ width: `${Math.abs(item.value) / max * visible * 100}%`, height: "100%", background: focused ? PAPER.accent : PAPER.ink }} /></div>
      </div>)}
    </div>
    <Source value={sourceRef} />
  </AbsoluteFill>;
};
