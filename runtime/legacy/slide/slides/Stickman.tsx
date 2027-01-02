import React from "react";
import type { Caption } from "@remotion/captions";
import { Easing, interpolate, useCurrentFrame } from "remotion";
import type { StickmanData } from "../../schema";
import { usePaper } from "../paperTheme";
import { useFocus } from "./PaperEvidence";

const ease = Easing.bezier(0.2, 0.8, 0.2, 1);

const progress = (frame: number, start: number, end: number) =>
  interpolate(frame, [start, end], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
    easing: ease,
  });

/** Colors of the drawings. Shapes, line widths, text sizes and timing are the same in every style. */
const useInk = () => {
  const { PAPER, bodyFont } = usePaper();
  return { ...PAPER, bodyFont, propStroke: { stroke: PAPER.ink, strokeWidth: 7, strokeLinecap: "round" as const } };
};

const LockProp: React.FC<{ active: number }> = ({ active }) => {
  const { accent, card, propStroke } = useInk();
  return (
    <g transform="translate(525 370)">
      <path d="M35 115 V70 A65 65 0 0 1 165 70 V115" fill="none" {...propStroke} />
      <rect x="10" y="110" width="180" height="150" rx="24" fill={card} {...propStroke} />
      <circle cx="100" cy="175" r="15" fill={accent} />
      <path d="M100 190 V220" {...propStroke} />
      {active > 0.5 && <path d="M195 130 L235 105" stroke={accent} strokeWidth="11" />}
    </g>
  );
};

const ChartProp: React.FC<{ active: number }> = ({ active }) => {
  const { accent, card, propStroke } = useInk();
  return (
    <g transform="translate(520 365)">
      <rect x="0" y="0" width="245" height="230" rx="18" fill={card} {...propStroke} />
      <path d="M35 185 L90 135 L140 155 L205 55" fill="none" stroke={accent} strokeWidth="13" strokeLinecap="round" strokeLinejoin="round" strokeDasharray="300" strokeDashoffset={300 * (1 - active)} />
      <circle cx="205" cy="55" r="10" fill={accent} />
    </g>
  );
};

const DocumentProp: React.FC<{ active: number }> = ({ active }) => {
  const { accent, card, propStroke } = useInk();
  return (
    <g transform="translate(555 330)">
      <path d="M0 0 H140 L205 65 V270 H0 Z" fill={card} {...propStroke} />
      <path d="M140 0 V65 H205 M35 115 H165 M35 160 H155 M35 205 H120" fill="none" {...propStroke} />
      <circle cx="170" cy="220" r={active * 25} fill={accent} />
    </g>
  );
};

const GearProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, accent, card } = useInk();
  return (
    <g transform={`translate(640 485) rotate(${active * 80})`}>
      <circle r="112" fill={card} stroke={ink} strokeWidth="7" />
      {[0, 45, 90, 135, 180, 225, 270, 315].map((a) => (
        <rect key={a} x="-15" y="-130" width="30" height="38" rx="5" fill={ink} transform={`rotate(${a})`} />
      ))}
      <circle r="42" fill={accent} stroke={ink} strokeWidth="7" />
    </g>
  );
};

const ScreenProp: React.FC<{ active: number }> = ({ active }) => {
  const { accent, card, screen, propStroke } = useInk();
  return (
    <g transform="translate(500 370)">
      <rect x="0" y="0" width="270" height="190" rx="17" fill={card} {...propStroke} />
      <rect x="22" y="22" width="226" height="135" rx="6" fill={screen} />
      <path d="M75 205 H195 M135 190 V205" {...propStroke} />
      <circle cx="135" cy="88" r={20 + active * 25} fill={accent} />
    </g>
  );
};

const PhoneGraphProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, accent, card, phone, step, bodyFont, propStroke } = useInk();
  return (
  <g transform="translate(520 275)" fontFamily={bodyFont}>
    <rect x="0" y="0" width="250" height="440" rx="38" fill={card} {...propStroke} />
    <rect x="17" y="43" width="216" height="345" rx="15" fill={phone} stroke={ink} strokeWidth="3" />
    <rect x="83" y="13" width="84" height="10" rx="5" fill={ink} />
    <path d="M97 416 H153" stroke={ink} strokeWidth="7" strokeLinecap="round" />
    <circle cx="193" cy="67" r="7" fill={accent} opacity={0.4 + active * 0.6} />
    <text x="32" y="75" fill={ink} fontSize="20" fontWeight="800">LIVE GRAPH</text>
    {[["Spec", 98], ["Check", 192], ["Commit", 286]].map(([label, y], index) => (
      <g key={label} opacity={progress(active, index * 0.18, 0.45 + index * 0.18)}>
        <rect x="40" y={Number(y)} width="170" height="57" rx="12" fill={index === 1 ? step : card} stroke={ink} strokeWidth="4" />
        <text x="125" y={Number(y) + 38} textAnchor="middle" fill={ink} fontSize="25" fontWeight="800">{label}</text>
      </g>
    ))}
    <path d="M125 155 V188 M125 249 V282" fill="none" stroke={ink} strokeWidth="5" strokeLinecap="round" opacity={active} />
    <path d="M211 220 H224 V126 H212" fill="none" stroke={accent} strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" opacity={active} />
    <path d="M211 126 l10 -7 v14 Z" fill={accent} opacity={active} />
  </g>
  );
};

const ArrayProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, accent, card, active: highlight, bodyFont, propStroke } = useInk();
  return (
  <g transform="translate(500 365)" fontFamily={bodyFont} fill={ink}>
    <text x="0" y="0" fontSize="32" fontWeight="700">nums</text>
    {[0, 1, 2, 3].map((i) => (
      <g key={i} transform={`translate(${i * 66} 28)`}>
        <rect width="58" height="70" rx="9" fill={active > 0.3 && (i === 0 || i === 2) ? highlight : card} {...propStroke} />
        <text x="29" y="45" fontSize="27" textAnchor="middle" fontWeight="700">{["a", "b", "c", "d"][i]}</text>
      </g>
    ))}
    <text x="5" y="165" fontSize="30" fontWeight="700">nums[i] + nums[j]</text>
    <text x="46" y="220" fontSize="33" fontWeight="800" fill={accent} opacity={active}>? = target</text>
  </g>
  );
};

const PairsProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, card, active: highlight, bodyFont, propStroke } = useInk();
  return (
  <g transform="translate(515 350)" fontFamily={bodyFont} fill={ink}>
    <text x="0" y="0" fontSize="33" fontWeight="700">Thử từng cặp</text>
    {["0,1", "0,2", "0,3", "1,2", "1,3", "2,3"].map((pair, i) => (
      <g key={pair} transform={`translate(${(i % 2) * 120} ${35 + Math.floor(i / 2) * 73})`}>
        <rect width="104" height="58" rx="12" fill={active > i / 6 ? highlight : card} {...propStroke} />
        <text x="52" y="39" fontSize="26" textAnchor="middle" fontWeight="700">{pair}</text>
      </g>
    ))}
  </g>
  );
};

const PointersProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, accent, card, bodyFont, propStroke } = useInk();
  return (
  <g transform="translate(500 370)" fontFamily={bodyFont} fill={ink}>
    <text x="0" y="0" fontSize="32" fontWeight="700">Đã sắp xếp</text>
    {[0, 1, 2, 3].map((i) => (
      <g key={i} transform={`translate(${i * 66} 40)`}>
        <rect width="58" height="65" rx="9" fill={card} {...propStroke} />
        <text x="29" y="43" fontSize="27" textAnchor="middle" fontWeight="700">{["a", "b", "c", "d"][i]}</text>
      </g>
    ))}
    <path d={`M${28 + active * 65} 185 V120 M${226 - active * 65} 185 V120`} fill="none" stroke={accent} strokeWidth="11" strokeLinecap="round" />
    <text x="0" y="230" fontSize="30" fontWeight="700">← hai con trỏ →</text>
  </g>
  );
};

const HashmapProp: React.FC<{ active: number }> = ({ active }) => {
  const { ink, accent, card, bodyFont, propStroke } = useInk();
  return (
  <g transform="translate(510 345)" fontFamily={bodyFont} fill={ink}>
    <rect width="255" height="280" rx="20" fill={card} {...propStroke} />
    <text x="25" y="52" fontSize="33" fontWeight="800">Hash Map</text>
    <path d="M20 70 H235 M20 175 H235" stroke={ink} strokeWidth="5" />
    <text x="28" y="125" fontSize="29" fontWeight="700">target − x</text>
    <text x="28" y="230" fontSize="32" fontWeight="700" fill={accent} opacity={active}>khớp!</text>
  </g>
  );
};

const PanelProp: React.FC<{ data: StickmanData; active: number }> = ({ data, active }) => {
  const { ink, accent, card, active: highlight, idle, row, bodyFont, propStroke } = useInk();
  const symbol = {
    terminal: ">_",
    file: "{}",
    history: "↺",
    scan: "⌕",
    shield: "✓",
  }[data.panelKind ?? "file"];
  return (
    <g transform="translate(490 345)" fontFamily={bodyFont} fill={ink}>
      <rect width="290" height="290" rx="20" fill={card} {...propStroke} />
      <path d="M0 68 H290" stroke={ink} strokeWidth="5" />
      <circle cx="25" cy="34" r="8" fill={accent} />
      <circle cx="50" cy="34" r="8" fill={idle} />
      <text x="265" y="48" fontSize="34" fontWeight="800" textAnchor="end" fill={accent}>{symbol}</text>
      <text x="18" y="105" fontSize="25" fontWeight="800">{data.panelTitle}</text>
      {data.panelLines?.map((line, index) => (
        <g key={`${index}-${line}`} opacity={progress(active, index * 0.25, 0.35 + index * 0.25)}>
          <rect x="18" y={126 + index * 49} width="254" height="39" rx="8" fill={index === 0 ? highlight : row} />
          <text x="27" y={153 + index * 49} fontSize="21" fontWeight="700">{line}</text>
        </g>
      ))}
    </g>
  );
};

const Prop: React.FC<{ data: StickmanData; active: number }> = ({ data, active }) => {
  const kind = data.prop;
  if (kind === "panel") return <PanelProp data={data} active={active} />;
  if (kind === "phone-graph") return <PhoneGraphProp active={active} />;
  if (kind === "lock") return <LockProp active={active} />;
  if (kind === "chart") return <ChartProp active={active} />;
  if (kind === "document") return <DocumentProp active={active} />;
  if (kind === "gear") return <GearProp active={active} />;
  if (kind === "array") return <ArrayProp active={active} />;
  if (kind === "pairs") return <PairsProp active={active} />;
  if (kind === "pointers") return <PointersProp active={active} />;
  if (kind === "hashmap") return <HashmapProp active={active} />;
  return <ScreenProp active={active} />;
};

const Figure: React.FC<{ action: StickmanData["action"]; frame: number; active: number }> = ({
  action,
  frame,
  active,
}) => {
  const { ink, card, cast } = useInk();
  const stride = Math.sin(frame * 0.24) * (1 - active) * 12;
  const reach = action === "point" ? -35 * active : action === "push" ? -18 * active : 12 * active;
  const leftArm = action === "celebrate" ? -65 * active : action === "inspect" ? -20 * active : 5;
  const stroke = { stroke: ink, strokeWidth: 9, strokeLinecap: "round" as const };
  return (
    <g data-motion="figure" transform={`translate(${130 + active * 18} ${330 - (action === "celebrate" ? Math.sin(frame * 0.3) * active * 13 : 0)})`}>
      <ellipse cx="180" cy="500" rx="105" ry="15" fill={cast} opacity="0.1" />
      <g transform={`rotate(${action === "inspect" ? -8 * active : action === "push" ? 6 * active : 0} 180 80)`}>
        <circle cx="180" cy="80" r="62" fill={card} {...stroke} />
        <circle cx="160" cy="75" r="5" fill={ink} />
        <circle cx="200" cy="75" r="5" fill={ink} />
        <path d={action === "celebrate" ? "M160 102 Q180 125 202 102" : action === "push" ? "M165 110 Q180 98 195 110" : "M166 110 Q181 118 195 108"} fill="none" stroke={ink} strokeWidth="5" />
      </g>
      <path d="M180 145 L180 310" {...stroke} />
      <path d={`M180 185 L${95 + leftArm} ${275 - active * 30}`} {...stroke} />
      <path d={`M180 185 L${300 + active * 65} ${240 + reach}`} {...stroke} />
      <path d={`M180 310 L${115 + stride} 480`} {...stroke} />
      <path d={`M180 310 L${245 - stride} 480`} {...stroke} />
      <path d={`M${95 + leftArm} ${275 - active * 30} l-13 14 M${300 + active * 65} ${240 + reach} l17 5`} {...stroke} />
    </g>
  );
};

export const Stickman: React.FC<{
  data: StickmanData;
  durationInFrames: number;
  focusText?: string;
  captions?: Caption[];
  startFrame?: number;
}> = ({ data, durationInFrames, focusText, captions, startFrame }) => {
  const { PAPER, paperCanvas, headingFont, r } = usePaper();
  const { accent } = PAPER;
  const frame = useCurrentFrame();
  const focused = useFocus(focusText, captions, startFrame);
  const sceneEnd = Math.max(1, durationInFrames - 1);
  const enter = progress(frame, 0, Math.min(16, sceneEnd * 0.25));
  const active = progress(frame, sceneEnd * 0.2, sceneEnd * 0.65);
  const reveal = progress(frame, sceneEnd * 0.68, sceneEnd * 0.82);
  return (
    <div style={{ position: "absolute", inset: 0, ...paperCanvas, overflow: "hidden" }}>
      <div style={{ position: "absolute", top: 280, left: 90, right: 90, fontFamily: headingFont, fontSize: 57, lineHeight: 1.2, fontWeight: 800, opacity: enter, transform: `translateY(${(1 - enter) * 32}px)`, textDecoration: focused ? "underline" : undefined, textDecorationColor: accent, textUnderlineOffset: 13 }}>{data.heading}</div>
      <div style={{ position: "absolute", top: 450, left: 90, background: accent, color: PAPER.onAccent, borderRadius: r(16), padding: "12px 24px", fontSize: 34, fontWeight: 800, opacity: enter }}>{data.keyword}</div>
      <svg viewBox="0 0 900 900" style={{ position: "absolute", top: 560, left: 55, width: 970, height: 970, opacity: enter, transform: `translateX(${(1 - enter) * -70}px)` }}>
        <path d="M45 820 H855" stroke={PAPER.floor} strokeWidth="8" strokeLinecap="round" />
        <g transform={`translate(${data.action === "push" ? active * 18 : 0} 0)`}>
          <Prop data={data} active={active} />
        </g>
        <Figure action={data.action} frame={frame} active={active} />
        {data.action === "inspect" && data.prop !== "phone-graph" && <circle cx="425" cy="470" r={35 + active * 18} fill="none" stroke={accent} strokeWidth="10" opacity={active} />}
        {data.action === "push" && <path d="M465 480 l55 0 m-18 -17 18 17 -18 17" fill="none" stroke={accent} strokeWidth="10" opacity={active} />}
        {data.action === "celebrate" && [0, 1, 2, 3].map((i) => <circle key={i} cx={360 + i * 90} cy={270 + (i % 2) * 60} r="12" fill={accent} opacity={active} />)}
      </svg>
      {/* Between the keyword and the drawing: under the floor the narration caption would cover it. */}
      {data.payoff && <div data-stickman-payoff style={{ position: "absolute", left: 90, right: 90, top: 590, fontSize: 42, fontWeight: 700, lineHeight: 1.25, opacity: reveal, transform: `translateY(${(1 - reveal) * 24}px)` }}>{data.payoff}</div>}
    </div>
  );
};
