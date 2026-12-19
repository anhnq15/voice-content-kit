import React from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { SlideTheme, WorkflowData } from "../../schema";
import { fontFamily } from "../fonts";
import {
  COLORS,
  CONTENT_BOTTOM_SAFE,
  fadeUp,
  GLASS_STYLE,
  popIn,
  slideAccent,
  statusColor,
  statusMark,
} from "../theme";

type WorkflowNode = WorkflowData["nodes"][number];
type WorkflowEdge = WorkflowData["edges"][number];

const CONNECTOR_HEIGHT = 64;
const CONNECTOR_DASH_LEN = 12;
const NODE_DELAY_BASE = 0.3;
const NODE_DELAY_STEP = 0.3;

// Row layout. ROW_WIDTH is the canonical horizontal extent every row
// claims; whether a row has 1 wide card or N narrower cards, the row
// always spans this width so SVG connectors between adjacent rows can
// share a single coordinate space. ROW_GAP is the horizontal gap
// between sibling cards in a parallel row.
const ROW_WIDTH = 800;
const ROW_GAP = 20;

// Two card-size modes. The slide picks ONE mode for the whole workflow
// based on whether any row has parallel siblings — that way cards in a
// single-node row and cards in a parallel row visually match.
const FULL_LABEL_FS = 48;
const FULL_SUB_FS = 34;
const FULL_PADDING = "32px 40px";
const FULL_BORDER_LEFT_W = 10;
const FULL_MARK_FS = 60;

const COMPACT_LABEL_FS = 38;
const COMPACT_SUB_FS = 26;
const COMPACT_PADDING = "24px 28px";
const COMPACT_BORDER_LEFT_W = 8;
const COMPACT_MARK_FS = 48;

// Auto-fit estimates (kept in lockstep with the CSS above). Per-row
// height = tallest card in the row; rows with `sub` are taller. We
// distinguish full and compact because compact mode genuinely shrinks
// the row box, not just the font.
const NODE_H_WITH_SUB_FULL = 170;
const NODE_H_NO_SUB_FULL = 110;
const NODE_H_WITH_SUB_COMPACT = 140;
const NODE_H_NO_SUB_COMPACT = 90;
const HEADING_BLOCK = 132;
const PADDING_TOP = 70;
const SAFE_CONTENT_HEIGHT = 1920 - PADDING_TOP - CONTENT_BOTTOM_SAFE;

const FLOW_DOT_COUNT = 3;
const FLOW_DOT_PERIOD_SEC = 1.4;

// ── Layout helpers ─────────────────────────────────────────────────

/**
 * Group nodes into rows by edges: each node's row index = longest path
 * from any root (node with no incoming edge). Computed via memoised
 * recursion; declaration order is preserved within each row. Workflows
 * with no edges fall back to a single row of all nodes (every node is
 * a root at level 0).
 */
function computeLayers(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): WorkflowNode[][] {
  if (nodes.length === 0) return [];
  const known = new Set(nodes.map((n) => n.id));
  const parents = new Map<string, string[]>();
  for (const n of nodes) parents.set(n.id, []);
  for (const e of edges) {
    if (known.has(e.from) && known.has(e.to)) {
      parents.get(e.to)!.push(e.from);
    }
  }
  const level = new Map<string, number>();
  const visiting = new Set<string>();
  const visit = (id: string): number => {
    const cached = level.get(id);
    if (cached !== undefined) return cached;
    if (visiting.has(id)) return 0; // cycle guard — shouldn't happen in a DAG
    visiting.add(id);
    const ps = parents.get(id) ?? [];
    const lvl = ps.length === 0 ? 0 : Math.max(...ps.map(visit)) + 1;
    visiting.delete(id);
    level.set(id, lvl);
    return lvl;
  };
  for (const n of nodes) visit(n.id);

  let maxLevel = 0;
  for (const v of level.values()) if (v > maxLevel) maxLevel = v;
  const rows: WorkflowNode[][] = Array.from(
    { length: maxLevel + 1 },
    () => [],
  );
  for (const n of nodes) rows[level.get(n.id)!].push(n);
  return rows.filter((r) => r.length > 0);
}

/**
 * Horizontal centre of card `i` within a row of `count` cards. Used as
 * the endpoint for SVG connectors between adjacent rows.
 */
function cardCenterX(i: number, count: number): number {
  const cardW = (ROW_WIDTH - (count - 1) * ROW_GAP) / count;
  return cardW / 2 + i * (cardW + ROW_GAP);
}

function cardWidthFor(count: number): number {
  return (ROW_WIDTH - (count - 1) * ROW_GAP) / count;
}

// ── ConnectorBlock (multi-edge SVG between two adjacent rows) ──────
//
// Replaces the old single-line Connector. Renders every edge that
// crosses from a node in `fromRow` to a node in `toRow` as one line
// inside a shared SVG canvas of width ROW_WIDTH × height CONNECTOR_HEIGHT.
//
// For each edge we use the geometric line length (Math.hypot) for the
// stroke-dasharray so the same "draw itself" animation works
// identically for vertical lines (1-to-1) and diagonals (forks /
// merges). Flow-dots are parametrically interpolated along the line so
// they ride the diagonal correctly.
//
// Limitation: edges that skip a row (e.g. row 0 → row 2 in a graph
// where row 1 exists) are not rendered. computeLayers places nodes at
// max(parent_level)+1 so this is uncommon in practice, but if a real
// graph needs it we'd render those at a higher layer with their own
// SVG canvas. For now, intentionally unsupported.
const ConnectorBlock: React.FC<{
  fromRow: WorkflowNode[];
  toRow: WorkflowNode[];
  edges: WorkflowEdge[];
  delaySec: number;
  frame: number;
  fps: number;
  accentColor: string;
  accentRgb: string;
}> = ({
  fromRow,
  toRow,
  edges,
  delaySec,
  frame,
  fps,
  accentColor,
  accentRgb,
}) => {
  const fromIdx = new Map(fromRow.map((n, i) => [n.id, i]));
  const toIdx = new Map(toRow.map((n, i) => [n.id, i]));
  const crossEdges = edges.filter(
    (e) => fromIdx.has(e.from) && toIdx.has(e.to),
  );

  // Single draw progress drives every line in the block — they all
  // appear in unison, which reads as one "transition between rows"
  // instead of N independent animations.
  const draw = spring({
    frame: frame - Math.round(delaySec * fps),
    fps,
    config: { damping: 18, stiffness: 110, mass: 0.8 },
    durationInFrames: Math.round(0.4 * fps),
  });
  const drawn = draw > 0.95;
  const localSec = Math.max(0, frame / fps - delaySec - 0.4);

  return (
    <div
      style={{
        width: ROW_WIDTH,
        height: CONNECTOR_HEIGHT,
        position: "relative",
      }}
    >
      <svg
        width={ROW_WIDTH}
        height={CONNECTOR_HEIGHT}
        style={{ display: "block", overflow: "visible" }}
      >
        {crossEdges.map((e, i) => {
          const x1 = cardCenterX(fromIdx.get(e.from)!, fromRow.length);
          const x2 = cardCenterX(toIdx.get(e.to)!, toRow.length);
          const broken = Boolean(e.broken);
          const len = Math.hypot(x2 - x1, CONNECTOR_HEIGHT);
          const stroke = broken ? COLORS.fail : COLORS.panelEdge;
          const dashArray = broken
            ? `${CONNECTOR_DASH_LEN} ${CONNECTOR_DASH_LEN}`
            : `${len} ${len}`;
          const offset = len * (1 - draw);
          const dots =
            drawn && !broken
              ? Array.from({ length: FLOW_DOT_COUNT }, (_, k) => {
                  const phase = k / FLOW_DOT_COUNT;
                  const t =
                    (localSec / FLOW_DOT_PERIOD_SEC + phase) % 1;
                  return {
                    cx: x1 + (x2 - x1) * t,
                    cy: CONNECTOR_HEIGHT * t,
                  };
                })
              : [];

          return (
            <React.Fragment key={i}>
              <line
                x1={x1}
                y1={0}
                x2={x2}
                y2={CONNECTOR_HEIGHT}
                stroke={stroke}
                strokeWidth={6}
                strokeLinecap="round"
                strokeDasharray={dashArray}
                strokeDashoffset={offset}
              />
              {dots.map((d, k) => (
                <circle
                  key={k}
                  cx={d.cx}
                  cy={d.cy}
                  r={4}
                  fill={accentColor}
                  style={{
                    filter: `drop-shadow(0 0 6px rgba(${accentRgb}, 0.85))`,
                  }}
                />
              ))}
              {broken ? (
                <foreignObject
                  x={(x1 + x2) / 2 - 30}
                  y={CONNECTOR_HEIGHT / 2 - 30}
                  width={60}
                  height={60}
                >
                  <div
                    style={{
                      ...popIn(frame, fps, delaySec + 0.4),
                      fontSize: 36,
                      fontWeight: 900,
                      color: COLORS.fail,
                      backgroundColor: COLORS.bg,
                      borderRadius: "50%",
                      width: 60,
                      height: 60,
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      border: `3px solid ${COLORS.fail}`,
                      transformOrigin: "center center",
                    }}
                  >
                    ✕
                  </div>
                </foreignObject>
              ) : null}
            </React.Fragment>
          );
        })}
      </svg>
    </div>
  );
};

export const Workflow: React.FC<{
  data: WorkflowData;
  theme?: SlideTheme;
}> = ({ data, theme }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const accent = slideAccent(theme);

  // Layered DAG layout from edges. When edges already encode a
  // branching structure (parallel agents, merge points), the workflow
  // renders that structure literally instead of squashing everything
  // into a single column. Linear data still produces N rows of 1 node,
  // matching the legacy single-column look.
  const layers = computeLayers(data.nodes, data.edges);
  const hasParallel = layers.some((r) => r.length > 1);
  const compact = hasParallel;

  // Auto-fit (defence-in-depth): if heading + rows + connectors still
  // exceed the safe content area, scale the whole stack proportionally
  // around its centre. Most real workflows shouldn't need this once
  // they're in row-layout, but the safety net stays so a freak
  // 10-layer graph never spills into the caption band.
  const NODE_H_SUB = compact ? NODE_H_WITH_SUB_COMPACT : NODE_H_WITH_SUB_FULL;
  const NODE_H_NOSUB = compact ? NODE_H_NO_SUB_COMPACT : NODE_H_NO_SUB_FULL;
  const colHeight =
    layers.reduce((sum, row) => {
      const rowH = Math.max(
        ...row.map((n) => (n.sub ? NODE_H_SUB : NODE_H_NOSUB)),
      );
      return sum + rowH;
    }, 0) + Math.max(0, layers.length - 1) * CONNECTOR_HEIGHT;
  const totalHeight = HEADING_BLOCK + colHeight;
  const fitScale = Math.min(1, SAFE_CONTENT_HEIGHT / totalHeight);

  return (
    <AbsoluteFill
      style={{
        fontFamily,
        padding: PADDING_TOP,
        paddingBottom: CONTENT_BOTTOM_SAFE,
        justifyContent: "center",
      }}
    >
      <div
        style={{
          transform: `scale(${fitScale})`,
          transformOrigin: "center center",
        }}
      >
        <div
          data-slide-el="heading"
          style={{
            ...fadeUp(frame, fps, 0),
            color: COLORS.text,
            fontWeight: 900,
            fontSize: 76,
            marginBottom: 48,
            textAlign: "center",
            lineHeight: 1.1,
            letterSpacing: "-1px",
          }}
        >
          {data.heading}
        </div>
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
          }}
        >
          {layers.map((row, rowIdx) => {
            const rowDelay = NODE_DELAY_BASE + rowIdx * NODE_DELAY_STEP;
            const connectorDelay = rowDelay - 0.18;
            const cardW = cardWidthFor(row.length);
            return (
              <React.Fragment key={rowIdx}>
                {rowIdx > 0 ? (
                  <ConnectorBlock
                    fromRow={layers[rowIdx - 1]}
                    toRow={row}
                    edges={data.edges}
                    delaySec={connectorDelay}
                    frame={frame}
                    fps={fps}
                    accentColor={accent.accent}
                    accentRgb={accent.accentRgb}
                  />
                ) : null}
                <div
                  style={{
                    display: "flex",
                    flexDirection: "row",
                    alignItems: "stretch",
                    gap: ROW_GAP,
                    width: ROW_WIDTH,
                  }}
                >
                  {row.map((node) => {
                    const color = statusColor(node.status);
                    return (
                      <div
                        key={node.id}
                        data-slide-el={`step-${data.nodes.indexOf(node) + 1}`}
                        style={{
                          ...popIn(frame, fps, rowDelay),
                          ...GLASS_STYLE,
                          width: cardW,
                          borderLeft: `${compact ? COMPACT_BORDER_LEFT_W : FULL_BORDER_LEFT_W}px solid ${color}`,
                          borderRadius: 32,
                          padding: compact ? COMPACT_PADDING : FULL_PADDING,
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: compact ? 16 : 32,
                          // popIn defaults transformOrigin to "left center";
                          // for a centered card we want it to grow from its
                          // own centre.
                          transformOrigin: "center center",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            minWidth: 0,
                          }}
                        >
                          <span
                            style={{
                              color: COLORS.text,
                              fontWeight: 900,
                              fontSize: compact
                                ? COMPACT_LABEL_FS
                                : FULL_LABEL_FS,
                              lineHeight: 1.1,
                            }}
                          >
                            {node.label}
                          </span>
                          {node.sub ? (
                            <span
                              style={{
                                color: COLORS.dim,
                                fontWeight: 500,
                                fontSize: compact
                                  ? COMPACT_SUB_FS
                                  : FULL_SUB_FS,
                                marginTop: 8,
                                lineHeight: 1.15,
                              }}
                            >
                              {node.sub}
                            </span>
                          ) : null}
                        </div>
                        <span
                          style={{
                            fontSize: compact ? COMPACT_MARK_FS : FULL_MARK_FS,
                            lineHeight: 1,
                            color,
                            filter: "drop-shadow(0 0 10px rgba(0,0,0,0.2))",
                            flexShrink: 0,
                          }}
                        >
                          {statusMark(node.status)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </AbsoluteFill>
  );
};
