import React, { useMemo } from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { ChartData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, formatStatNumber, useTheme } from "../theme";

// ────────────────────────────────────────────────────────────────────
// Chart slide — three kinds:
//   - "bar":   horizontal bars, ranked top→bottom. Each bar grows
//              with a per-item spring; a tabular-numerals value sits
//              at the right edge counting up as the bar fills.
//   - "line":  single polyline drawn via stroke-dashoffset. Y-axis
//              auto-scales to data min/max; x-axis labels under
//              each tick.
//   - "donut": SVG circle with stroke-dasharray reveal per segment.
//              Per-item legend below.
//
// All maths is pure (no Chart.js) so the chart is deterministic
// across re-renders, which is what Remotion requires.
// ────────────────────────────────────────────────────────────────────

/** The color an item brings is chosen for the look of `classic`; every other style uses its own palette. */
const useItemColors = () => {
  const { tokens, classic } = useTheme();
  return {
    own: (color?: string): string | undefined => (classic ? color : undefined),
    palette: (i: number): string => tokens.chart[i % tokens.chart.length],
  };
};

const BAR_DELAY_BASE = 0.3;
const BAR_DELAY_STEP = 0.12;

export const Chart: React.FC<{ data: ChartData }> = ({ data }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { COLORS, headingFont, bodyFont, fadeUp } = useTheme();

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 70,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      <div
        style={{
          ...fadeUp(frame, fps, 0),
          fontFamily: headingFont,
          color: COLORS.text,
          fontWeight: 900,
          fontSize: 72,
          marginBottom: 48,
          lineHeight: 1.1,
          letterSpacing: "-1px",
        }}
      >
        {data.heading}
      </div>

      {data.kind === "bar" ? (
        <BarChart data={data} frame={frame} fps={fps} />
      ) : data.kind === "line" ? (
        <LineChart data={data} frame={frame} fps={fps} />
      ) : (
        <DonutChart data={data} frame={frame} fps={fps} />
      )}
    </AbsoluteFill>
  );
};

const BarChart: React.FC<{
  data: ChartData;
  frame: number;
  fps: number;
}> = ({ data, frame, fps }) => {
  const { COLORS, pace, r, border, tint, glow, lit } = useTheme();
  const { own, palette } = useItemColors();
  const max = Math.max(...data.items.map((i) => i.value), 0.0001);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
      {data.items.map((it, i) => {
        const fill = spring({
          frame: frame - Math.round((BAR_DELAY_BASE + i * BAR_DELAY_STEP) * pace * fps),
          fps,
          config: { damping: 22, stiffness: 100, mass: 0.8 },
          durationInFrames: Math.round(0.7 * pace * fps),
        });
        const widthPct = (it.value / max) * 100 * fill;
        const animatedValue = it.value * fill;
        const itemColor = own(it.color);
        const color = itemColor ?? palette(i);
        return (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "baseline",
                color: COLORS.text,
              }}
            >
              <span style={{ fontWeight: 800, fontSize: 38 }}>{it.label}</span>
              <span
                style={{
                  fontWeight: 900,
                  fontSize: 38,
                  color: color,
                  fontVariantNumeric: "tabular-nums",
                }}
              >
                {formatStatNumber(animatedValue, it.value)}
                {data.unit ? (
                  <span style={{ opacity: 0.7, marginLeft: 6 }}>
                    {data.unit}
                  </span>
                ) : null}
              </span>
            </div>
            <div
              style={{
                height: 28,
                width: "100%",
                backgroundColor: tint(0.06),
                borderRadius: r(14),
                overflow: "hidden",
                border: `${border(1)}px solid ${tint(0.08)}`,
              }}
            >
              <div
                style={{
                  height: "100%",
                  width: `${widthPct}%`,
                  background: itemColor
                    ? `linear-gradient(90deg, ${itemColor}, ${itemColor}cc)`
                    : COLORS.accentGradient,
                  borderRadius: r(14),
                  boxShadow: `0 0 20px ${itemColor ? lit(itemColor) : glow(0.45)}`,
                }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

const LineChart: React.FC<{
  data: ChartData;
  frame: number;
  fps: number;
}> = ({ data, frame, fps }) => {
  const { COLORS, bodyFont, pace, tint, glow, accentAt } = useTheme();
  const { palette } = useItemColors();
  const W = 920;
  const H = 600;
  const PAD = 60;
  const innerW = W - PAD * 2;
  const innerH = H - PAD * 2;
  const values = data.items.map((i) => i.value);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const span = Math.max(1, max - min);

  const points = data.items.map((it, i) => {
    const x = PAD + (i / (data.items.length - 1)) * innerW;
    const y = PAD + innerH - ((it.value - min) / span) * innerH;
    return { x, y, label: it.label, value: it.value };
  });
  const path = useMemo(
    () =>
      points
        .map((p, i) => (i === 0 ? `M ${p.x} ${p.y}` : `L ${p.x} ${p.y}`))
        .join(" "),
    [points],
  );
  const pathLen = useMemo(() => {
    let len = 0;
    for (let i = 1; i < points.length; i++) {
      const dx = points[i].x - points[i - 1].x;
      const dy = points[i].y - points[i - 1].y;
      len += Math.sqrt(dx * dx + dy * dy);
    }
    return len;
  }, [points]);

  const draw = spring({
    frame: frame - Math.round(0.3 * pace * fps),
    fps,
    config: { damping: 22, stiffness: 80, mass: 0.9 },
    durationInFrames: Math.round(1.4 * pace * fps),
  });
  const offset = pathLen * (1 - draw);

  return (
    <svg width={W} height={H} style={{ display: "block", margin: "0 auto" }}>
      <defs>
        <linearGradient id="line-grad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stopColor={COLORS.accent} />
          <stop offset="100%" stopColor={palette(1)} />
        </linearGradient>
        <linearGradient id="line-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={accentAt(0.45)} />
          <stop offset="100%" stopColor={accentAt(0)} />
        </linearGradient>
      </defs>
      {/* gridlines (3) */}
      {[0.25, 0.5, 0.75].map((g, i) => (
        <line
          key={i}
          x1={PAD}
          x2={W - PAD}
          y1={PAD + innerH * g}
          y2={PAD + innerH * g}
          stroke={tint(0.08)}
          strokeWidth={1}
        />
      ))}
      {/* area under the line, opacity tied to draw progress */}
      {draw > 0.05 ? (
        <path
          d={`${path} L ${points[points.length - 1].x} ${PAD + innerH} L ${points[0].x} ${PAD + innerH} Z`}
          fill="url(#line-fill)"
          opacity={draw}
        />
      ) : null}
      {/* the polyline itself */}
      <path
        d={path}
        fill="none"
        stroke="url(#line-grad)"
        strokeWidth={6}
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray={pathLen}
        strokeDashoffset={offset}
        style={{
          filter: `drop-shadow(0 0 12px ${glow(0.6)})`,
        }}
      />
      {/* point markers, fade in with draw */}
      {points.map((p, i) => {
        const pointTime = i / Math.max(1, points.length - 1);
        const visible = draw > pointTime ? 1 : 0;
        return (
          <g key={i} opacity={visible}>
            <circle
              cx={p.x}
              cy={p.y}
              r={10}
              fill={COLORS.accent}
              stroke={COLORS.text}
              strokeWidth={3}
            />
            <text
              x={p.x}
              y={p.y - 22}
              textAnchor="middle"
              fill={COLORS.text}
              fontFamily={bodyFont}
              fontWeight={800}
              fontSize={26}
              style={{ fontVariantNumeric: "tabular-nums" }}
            >
              {formatStatNumber(p.value, p.value)}
              {data.unit ?? ""}
            </text>
            <text
              x={p.x}
              y={H - PAD + 36}
              textAnchor="middle"
              fill={COLORS.dim}
              fontFamily={bodyFont}
              fontWeight={600}
              fontSize={24}
            >
              {p.label}
            </text>
          </g>
        );
      })}
    </svg>
  );
};

const DonutChart: React.FC<{
  data: ChartData;
  frame: number;
  fps: number;
}> = ({ data, frame, fps }) => {
  const { COLORS, pace, r, tint, lit, fadeUp } = useTheme();
  const { own, palette } = useItemColors();
  const total = data.items.reduce((acc, it) => acc + it.value, 0);
  const R = 200;
  const STROKE = 60;
  const C = 2 * Math.PI * R;

  // Reveal segments sequentially.
  let cumulative = 0;
  const segments = data.items.map((it, i) => {
    const fraction = it.value / Math.max(1, total);
    const segDelay = 0.3 + i * 0.18;
    const draw = spring({
      frame: frame - Math.round(segDelay * pace * fps),
      fps,
      config: { damping: 22, stiffness: 90, mass: 0.8 },
      durationInFrames: Math.round(0.6 * pace * fps),
    });
    const length = C * fraction;
    const offset = -C * cumulative;
    cumulative += fraction;
    return {
      label: it.label,
      value: it.value,
      color: own(it.color) ?? palette(i),
      length: length * draw,
      gap: C - length * draw,
      offset,
      fraction,
    };
  });

  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        gap: 60,
      }}
    >
      <svg width={R * 2 + STROKE * 2} height={R * 2 + STROKE * 2}>
        <g
          transform={`translate(${R + STROKE}, ${R + STROKE}) rotate(-90)`}
        >
          <circle
            r={R}
            fill="none"
            stroke={tint(0.06)}
            strokeWidth={STROKE}
          />
          {segments.map((s, i) => (
            <circle
              key={i}
              r={R}
              fill="none"
              stroke={s.color}
              strokeWidth={STROKE}
              strokeLinecap="butt"
              strokeDasharray={`${s.length} ${s.gap}`}
              strokeDashoffset={s.offset}
              style={{
                filter: `drop-shadow(0 0 10px ${lit(s.color)})`,
              }}
            />
          ))}
        </g>
      </svg>

      <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
        {segments.map((s, i) => (
          <div
            key={i}
            style={{
              ...fadeUp(frame, fps, 0.4 + i * 0.18),
              display: "flex",
              alignItems: "center",
              gap: 16,
              color: COLORS.text,
              fontWeight: 700,
              fontSize: 32,
            }}
          >
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: r(8),
                backgroundColor: s.color,
                boxShadow: `0 0 12px ${lit(s.color)}`,
              }}
            />
            <span>{s.label}</span>
            <span
              style={{
                color: s.color,
                fontWeight: 900,
                fontVariantNumeric: "tabular-nums",
              }}
            >
              {(s.fraction * 100).toFixed(0)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};
