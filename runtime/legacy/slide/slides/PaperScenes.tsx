import React from "react";
import { AbsoluteFill, interpolate, useCurrentFrame } from "remotion";
import type { BulletsData, ComparisonData, TitleData, WorkflowData } from "../../schema";
import { usePaper } from "../paperTheme";
import { useFocus, type EvidenceProps } from "./PaperEvidence";

const reveal = (frame: number, index: number, pace: number) => interpolate(frame, [(8 + index * 12) * pace, (20 + index * 12) * pace], [0, 1], {
  extrapolateLeft: "clamp", extrapolateRight: "clamp",
});

/** Entrance of the card at `index`: its opacity, and the rise of `shift` px that `fade` leaves out. */
const useReveal = () => {
  const frame = useCurrentFrame();
  const { pace, moves } = usePaper();
  return (index: number, shift = 28) => {
    const visible = reveal(frame, index, pace);
    return { opacity: visible, transform: moves ? `translateY(${(1 - visible) * shift}px)` : undefined };
  };
};

const PaperHeading: React.FC<{ text: string; focused?: boolean }> = ({ text, focused }) => {
  const { PAPER, headingFont } = usePaper();
  return <div style={{ fontFamily: headingFont, fontSize: 59, lineHeight: 1.18, fontWeight: 850, marginBottom: 115, textDecoration: focused ? "underline" : undefined, textDecorationColor: PAPER.accent, textUnderlineOffset: 15 }}>{text}</div>;
};

const PaperCard: React.FC<{ text: string; index: number; sub?: string; focused?: boolean }> = ({ text, index, sub, focused }) => {
  const { PAPER, paperCard } = usePaper();
  const enter = useReveal();
  return <div style={{
    ...paperCard({ width: 6, radius: 24, shadow: [12, 13], focused }),
    padding: "29px 36px", minHeight: 125, ...enter(index),
  }}>
    <div style={{ display: "flex", gap: 25, alignItems: "baseline", fontSize: 42, lineHeight: 1.2, fontWeight: 800 }}>
      <span style={{ color: PAPER.accent }}>{index + 1}.</span><span>{text}</span>
    </div>
    {sub && <div style={{ marginLeft: 65, marginTop: 12, color: PAPER.muted, fontSize: 30 }}>{sub}</div>}
  </div>;
};

const PaperLayout: React.FC<{ heading: string; children: React.ReactNode; focused?: boolean }> = ({ heading, children, focused }) => {
  const { paperCanvas } = usePaper();
  return <AbsoluteFill style={{ ...paperCanvas, padding: "260px 80px 290px" }}>
    <PaperHeading text={heading} focused={focused} />
    <div style={{ display: "flex", flexDirection: "column", gap: 47 }}>{children}</div>
  </AbsoluteFill>;
};

export const PaperBullets: React.FC<{ data: BulletsData } & EvidenceProps> = ({ data, focusText, captions, startFrame }) => {
  const focused = useFocus(focusText, captions, startFrame);
  return <PaperLayout heading={data.heading} focused={focused}>
    {data.items.map((item, index) => <PaperCard key={`${index}-${item.text}`} index={index} text={item.text} focused={focused && Boolean(focusText && item.text.toLocaleLowerCase().includes(focusText.toLocaleLowerCase()))} />)}
  </PaperLayout>;
};

export const PaperTitle: React.FC<{ data: TitleData } & EvidenceProps> = ({ data, sourceRef, focusText, captions, startFrame }) => {
  const { PAPER, paperCanvas, paperCard, headingFont, border } = usePaper();
  const enter = useReveal();
  const focused = useFocus(focusText, captions, startFrame);
  const sourceUrl = sourceRef?.startsWith("https://") ? sourceRef.replace(/^https:\/\//, "").replace(/\/$/, "") : null;
  return <AbsoluteFill style={{ ...paperCanvas, padding: "320px 80px 280px" }}>
    {data.badge && <div style={{ color: PAPER.accent, fontSize: 35, fontWeight: 800, marginBottom: 60 }}>{data.badge}</div>}
    <div style={{ fontFamily: headingFont, fontSize: 82, lineHeight: 1.12, fontWeight: 900, ...enter(0, 36), textDecoration: focused ? "underline" : undefined, textDecorationColor: PAPER.accent }}>{data.heading}</div>
    {data.subheading && <div style={{ marginTop: 205, padding: "54px 52px", ...paperCard({ width: 5, radius: 24, shadow: [14, 15] }), borderLeft: `${border(18)}px solid ${PAPER.accent}`, ...enter(2) }}>
      <div style={{ color: PAPER.ink, fontSize: 46, lineHeight: 1.25, fontWeight: 750 }}>{data.subheading}</div>
    </div>}
    {sourceUrl && <div style={{ marginTop: 245, opacity: enter(4).opacity }}>
      <div style={{ fontSize: 29, fontWeight: 850, color: PAPER.accent, letterSpacing: 3, marginBottom: 20 }}>MỞ NGUỒN ↗</div>
      <div style={{ fontSize: 38, fontWeight: 700, color: PAPER.ink, overflowWrap: "anywhere" }}>{sourceUrl}</div>
    </div>}
  </AbsoluteFill>;
};

export const PaperWorkflow: React.FC<{ data: WorkflowData } & EvidenceProps> = ({ data, focusText, captions, startFrame }) => {
  const { PAPER, paperCanvas, paperCard, r } = usePaper();
  const enter = useReveal();
  const focused = useFocus(focusText, captions, startFrame);
  if (data.nodes.length > 6) return <PaperLayout heading={data.heading} focused={focused}>
    {data.nodes.map((node, index) => <PaperCard key={node.id} index={index} text={node.label} sub={node.sub} focused={focused} />)}
  </PaperLayout>;
  const count = data.nodes.length;
  const cardHeight = count > 4 ? 110 : 136;
  const step = count > 1 ? Math.min(240, 760 / (count - 1)) : 240;
  const top = (index: number) => 480 + index * step;
  const indexById = new Map(data.nodes.map((node, index) => [node.id, index]));
  const edges = data.edges.flatMap((edge) => {
    const from = indexById.get(edge.from);
    const to = indexById.get(edge.to);
    return from == null || to == null || from === to ? [] : [{ ...edge, fromIndex: from, toIndex: to }];
  });
  return <AbsoluteFill style={paperCanvas}>
    <div style={{ position: "absolute", top: 260, left: 80, right: 80 }}><PaperHeading text={data.heading} focused={focused} /></div>
    <svg width="1080" height="1920" viewBox="0 0 1080 1920" style={{ position: "absolute", inset: 0 }}>
      <defs>
        <marker id="paper-workflow-arrow" markerWidth="12" markerHeight="12" refX="9" refY="6" orient="auto"><path d="M0 0 L12 6 L0 12 Z" fill={PAPER.ink} /></marker>
        <marker id="paper-workflow-fail" markerWidth="12" markerHeight="12" refX="9" refY="6" orient="auto"><path d="M0 0 L12 6 L0 12 Z" fill={PAPER.accent} /></marker>
      </defs>
      {edges.map((edge, index) => {
        const adjacent = edge.toIndex === edge.fromIndex + 1;
        const y1 = top(edge.fromIndex) + cardHeight;
        const y2 = top(edge.toIndex);
        const loop = !adjacent;
        const path = adjacent ? `M 460 ${y1 + 8} V ${y2 - 15}`
          : `M 860 ${top(edge.fromIndex) + cardHeight / 2} H 946 V ${top(edge.toIndex) + cardHeight / 2} H 878`;
        const color = focused || edge.label === "fail" || edge.broken ? PAPER.accent : PAPER.ink;
        const labelY = adjacent ? (y1 + y2) / 2 + 11 : (top(edge.fromIndex) + top(edge.toIndex) + cardHeight) / 2;
        return <g key={`${edge.from}-${edge.to}-${index}`} opacity={enter(Math.max(edge.fromIndex, edge.toIndex)).opacity}>
          <path d={path} fill="none" stroke={color} strokeWidth={7} strokeLinejoin="round" markerEnd={`url(#${edge.label === "fail" || edge.broken ? "paper-workflow-fail" : "paper-workflow-arrow"})`} />
          {edge.label && <g><rect x={loop ? 873 : 500} y={labelY - 29} width={edge.label.length * 20 + 27} height={43} rx={r(12)} fill={PAPER.card} /><text x={loop ? 884 : 511} y={labelY + 2} fill={color} fontSize={28} fontWeight={850}>{edge.label}</text></g>}
        </g>;
      })}
    </svg>
    {data.nodes.map((node, index) => {
      return <div key={node.id} style={{ position: "absolute", left: 80, top: top(index), width: 780, height: cardHeight, boxSizing: "border-box", display: "flex", alignItems: "center", gap: 24, ...paperCard({ width: 6, radius: 24, shadow: [12, 13], focused }), padding: "20px 30px", ...enter(index) }}>
        <span style={{ color: PAPER.accent, fontSize: 42, fontWeight: 850 }}>{index + 1}.</span>
        <div><div style={{ color: PAPER.ink, fontSize: count > 4 ? 34 : 40, lineHeight: 1.1, fontWeight: 800 }}>{node.label}</div>{node.sub && <div style={{ color: PAPER.muted, fontSize: 25, marginTop: 5 }}>{node.sub}</div>}</div>
      </div>;
    })}
  </AbsoluteFill>;
};

const ComparisonSide: React.FC<{ title: string; points: string[]; index: number; focused?: boolean }> = ({ title, points, index, focused }) => {
  const { PAPER, paperCard } = usePaper();
  const enter = useReveal();
  return <div style={{
    flex: 1, ...paperCard({ width: 6, radius: 24, shadow: [10, 10], focused }),
    padding: 30, ...enter(index),
  }}>
    <div style={{ fontSize: 42, fontWeight: 850, marginBottom: 45 }}>{title}</div>
    {points.map((point, pointIndex) => <div key={`${pointIndex}-${point}`} style={{ fontSize: 33, lineHeight: 1.3, marginBottom: 32 }}>
      <span style={{ color: PAPER.accent, marginRight: 13 }}>•</span>{point}
    </div>)}
  </div>;
};

export const PaperComparison: React.FC<{ data: ComparisonData } & EvidenceProps> = ({ data, focusText, captions, startFrame }) => {
  const focused = useFocus(focusText, captions, startFrame);
  const matching = (points: string[]) => focused && Boolean(focusText?.toLocaleLowerCase().split(/\s+|,|\//u).some((word) => word.length >= 4 && points.some((point) => point.toLocaleLowerCase().includes(word))));
  return <PaperLayout heading={data.heading} focused={focused}>
    <div style={{ display: "flex", gap: 35 }}>
      <ComparisonSide title={data.left.title} points={data.left.points} index={0} focused={matching(data.left.points)} />
      <ComparisonSide title={data.right.title} points={data.right.points} index={1} focused={matching(data.right.points)} />
    </div>
  </PaperLayout>;
};
