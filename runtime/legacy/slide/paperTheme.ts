import type { CSSProperties } from "react";

export const PAPER = {
  background: "#fdfdfc",
  ink: "#20252b",
  accent: "#f28b3b",
  muted: "#6b7178",
  grid: "rgba(76,90,105,.036)",
};

export const paperCanvas: CSSProperties = {
  backgroundColor: PAPER.background,
  backgroundImage: `linear-gradient(${PAPER.grid} 1px, transparent 1px), linear-gradient(90deg, ${PAPER.grid} 1px, transparent 1px)`,
  backgroundSize: "64px 64px",
  color: PAPER.ink,
  fontFamily: "Be Vietnam Pro, sans-serif",
};
