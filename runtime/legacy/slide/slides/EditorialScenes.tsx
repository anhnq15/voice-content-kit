import React from "react";
import type { CSSProperties } from "react";
import type { Caption } from "@remotion/captions";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import type { KineticData, SketchData } from "../../schema";
import { usePaper } from "../paperTheme";
import { useFocus } from "./PaperEvidence";

const reveal = (frame: number, start: number) => interpolate(frame, [start, start + 12], [0, 1], {
  extrapolateLeft: "clamp", extrapolateRight: "clamp",
});
const phraseStack: CSSProperties = {
  display: "flex", flexDirection: "column", gap: 34,
  justifyContent: "center", minHeight: 880,
};
const sketchHeading: CSSProperties = {
  fontSize: 61, lineHeight: 1.15, fontWeight: 850, marginBottom: 110,
};

const Phrase: React.FC<{ text: string; index: number; active: number; span: number; frame: number; focused: boolean }> = ({
  text, index, active, span, frame, focused,
}) => {
  const { PAPER, headingFont, moves } = usePaper();
  const visible = reveal(frame, 10 + index * span);
  return <div data-motion={index === active ? "phrase" : undefined} style={{
    fontFamily: headingFont, fontSize: text.length > 22 ? 62 : 79, lineHeight: 1.1, fontWeight: 900,
    color: index === active ? PAPER.accent : PAPER.ink,
    textDecoration: focused && index === active ? "underline" : undefined,
    textDecorationColor: PAPER.accent,
    textUnderlineOffset: 12,
    opacity: visible * (index < active ? 0.55 : 1),
    transform: moves ? `translateY(${(1 - visible) * 36}px)` : undefined,
  }}>{text}</div>;
};

export const Kinetic: React.FC<{ data: KineticData; durationInFrames: number; focusText?: string; captions?: Caption[]; startFrame?: number }> = ({ data, durationInFrames, focusText, captions, startFrame }) => {
  const { PAPER, paperCanvas } = usePaper();
  const frame = useCurrentFrame();
  const focused = useFocus(focusText, captions, startFrame);
  const span = Math.max(18, (durationInFrames - 20) / data.phrases.length);
  const active = Math.min(data.phrases.length - 1, Math.floor(Math.max(0, frame - 10) / span));
  return <AbsoluteFill style={{ ...paperCanvas, padding: "260px 76px" }}>
    {data.heading && <div style={{ color: PAPER.muted, fontSize: 35, fontWeight: 700, marginBottom: 95 }}>{data.heading}</div>}
    <div style={phraseStack}>
      {data.phrases.map((text, index) => <Phrase key={`${index}-${text}`} text={text} index={index} active={active} span={span} frame={frame} focused={focused} />)}
    </div>
  </AbsoluteFill>;
};

const SketchStep: React.FC<{ text: string; index: number; span: number; frame: number; focused: boolean }> = ({ text, index, span, frame, focused }) => {
  const { PAPER, paperCard, moves } = usePaper();
  const visible = reveal(frame, 10 + index * span);
  return <React.Fragment>
    {index > 0 && <div style={{ color: PAPER.accent, fontSize: 68, height: 70, marginLeft: 65, opacity: visible }}>↓</div>}
    <div style={{
      ...paperCard({ width: 7, radius: 25, shadow: [12, 12], focused }),
      padding: "35px 43px", fontSize: 43, fontWeight: 800, opacity: visible,
      transform: moves ? `translateX(${(1 - visible) * -50}px)` : undefined,
    }}><span style={{ color: PAPER.accent, marginRight: 27 }}>{index + 1}.</span>{text}</div>
  </React.Fragment>;
};

export const Sketch: React.FC<{ data: SketchData; durationInFrames: number; focusText?: string; captions?: Caption[]; startFrame?: number }> = ({ data, durationInFrames, focusText, captions, startFrame }) => {
  const { paperCanvas, headingFont } = usePaper();
  const frame = useCurrentFrame();
  const focused = useFocus(focusText, captions, startFrame);
  const span = Math.max(18, (durationInFrames - 15) / data.steps.length);
  return <AbsoluteFill style={{ ...paperCanvas, padding: "250px 80px" }}>
    <div style={{ ...sketchHeading, fontFamily: headingFont }}>{data.heading}</div>
    <div style={{ display: "flex", flexDirection: "column", gap: 33 }}>
      {data.steps.map((text, index) => <SketchStep key={`${index}-${text}`} text={text} index={index} span={span} frame={frame} focused={focused && Boolean(focusText && text.toLocaleLowerCase().includes(focusText.toLocaleLowerCase()))} />)}
    </div>
  </AbsoluteFill>;
};
