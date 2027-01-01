import React from "react";
import {
  AbsoluteFill,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { HtmlTourConfig } from "../schema.tour";
import type { SlideWindow } from "../slide/timing";
import { useVisualStyle } from "../slide/visual-style";
import { alpha } from "../../visual-style.mjs";

// ────────────────────────────────────────────────────────────────────
// AnnotationInk — a hand-drawn SVG mark (circle or arrow) drawn over
// the focused bbox once the camera has settled. The stroke
// "draws itself" via strokeDashoffset interpolation, which gives the
// mark an analog, hand-drawn feel.
//
// The annotation lives in OUTPUT coordinate space (not iframe space):
// the camera transform places the iframe, but the annotation sits on
// top of the camera so we draw it where the bbox CURRENTLY appears
// on screen. Math: the bbox centre on screen = bbox.centre × scale
// + translate, exactly the same transform CameraStage uses to
// position the iframe.
//
// Ink colour is `mark` of the visual style: amber in `classic`, which reads
// against most page palettes.
// ────────────────────────────────────────────────────────────────────

const INK_WIDTH = 6;

type Annotation = NonNullable<HtmlTourConfig["segments"][number]["annotation"]>;

export const AnnotationInk: React.FC<{
  segments: HtmlTourConfig["segments"];
  windows: SlideWindow[];
  iframeViewport: { w: number; h: number };
  output: { w: number; h: number };
  padding: number;
}> = ({ segments, windows, iframeViewport, output, padding }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {segments.map((seg, i) => {
        const ann = seg.annotation;
        if (!ann) return null;
        const w = windows[i];
        if (!w) return null;
        if (frame < w.fromFrame) return null;
        if (frame >= w.fromFrame + w.durationInFrames) return null;

        // Compute the on-screen position of the bbox. We use the SAME
        // fitTransform math CameraStage uses, inlined here so we
        // don't depend on importing the whole focus-math module.
        const bbox = seg.focus.bbox;
        const fit = Math.min(
          (output.w - 2 * padding) / bbox.w,
          (output.h - 2 * padding) / bbox.h,
          2.5,
        );
        const cover = Math.max(
          output.w / iframeViewport.w,
          output.h / iframeViewport.h,
        );
        const scale = Math.max(cover, fit);
        const cx = bbox.x + bbox.w / 2;
        const cy = bbox.y + bbox.h / 2;
        const tx = output.w / 2 - cx * scale;
        const ty = output.h / 2 - cy * scale;

        // bbox edges in output space
        const x = bbox.x * scale + tx;
        const y = bbox.y * scale + ty;
        const bw = bbox.w * scale;
        const bh = bbox.h * scale;

        // Ink reveal — starts ~0.5s into the segment so the camera
        // and tile reveal lead first, then the annotation lands.
        const ink = spring({
          frame: frame - w.fromFrame - Math.round(0.5 * fps),
          fps,
          config: { damping: 22, stiffness: 80, mass: 1 },
          durationInFrames: Math.round(0.7 * fps),
        });
        if (ink <= 0) return null;

        const overshoot = 18; // padding past the bbox so the ink frames it generously

        return (
          <AnnotationGlyph
            key={`ink-${seg.id}`}
            kind={ann}
            x={x - overshoot}
            y={y - overshoot}
            width={bw + overshoot * 2}
            height={bh + overshoot * 2}
            progress={ink}
          />
        );
      })}
    </AbsoluteFill>
  );
};

// Path geometry per annotation type. Circle is an ellipse around the
// bbox; arrow is a curved hand-drawn line ending in a short head.
const AnnotationGlyph: React.FC<{
  kind: Annotation;
  x: number;
  y: number;
  width: number;
  height: number;
  progress: number;
}> = ({ kind, x, y, width, height, progress }) => {
  const { tokens, lit } = useVisualStyle();
  const ink = tokens.overrides.mark;
  const glow = `drop-shadow(0 0 12px ${lit(alpha(ink, 0.75))})`;
  if (kind === "circle") {
    const rx = width / 2;
    const ry = height / 2;
    const cx = x + rx;
    const cy = y + ry;
    // Ellipse approximation by 4 cubic Bezier segments. We compute
    // the path length once for stroke-dasharray reveal.
    const k = 0.5522847498;
    const path = `M ${cx} ${cy - ry} C ${cx + rx * k} ${cy - ry}, ${cx + rx} ${cy - ry * k}, ${cx + rx} ${cy} C ${cx + rx} ${cy + ry * k}, ${cx + rx * k} ${cy + ry}, ${cx} ${cy + ry} C ${cx - rx * k} ${cy + ry}, ${cx - rx} ${cy + ry * k}, ${cx - rx} ${cy} C ${cx - rx} ${cy - ry * k}, ${cx - rx * k} ${cy - ry}, ${cx} ${cy - ry}`;
    // Approximate ellipse perimeter (Ramanujan)
    const h = Math.pow(rx - ry, 2) / Math.pow(rx + ry, 2);
    const perim =
      Math.PI * (rx + ry) * (1 + (3 * h) / (10 + Math.sqrt(4 - 3 * h)));
    return (
      <svg
        style={{ position: "absolute", inset: 0 }}
        width="100%"
        height="100%"
      >
        <path
          d={path}
          stroke={ink}
          strokeWidth={INK_WIDTH}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={perim}
          strokeDashoffset={perim * (1 - progress)}
          style={{
            filter: glow,
          }}
        />
      </svg>
    );
  }
  // arrow — curved line from the bottom-right corner pointing at
  // the centre of the bbox.
  const sx = x + width + 80;
  const sy = y + height + 60;
  const ex = x + width * 0.85;
  const ey = y + height * 0.6;
  const ctlX = sx;
  const ctlY = ey;
  const path = `M ${sx} ${sy} Q ${ctlX} ${ctlY} ${ex} ${ey}`;
  // Approximate by a single Bezier — perimeter ≈ chord length × 1.15
  const chord = Math.sqrt(Math.pow(ex - sx, 2) + Math.pow(ey - sy, 2)) * 1.15;
  // Arrowhead — pair of short strokes at the end.
  const headSize = 22;
  // Direction from ctl→end
  const dx = ex - ctlX;
  const dy = ey - ctlY;
  const len = Math.max(0.0001, Math.sqrt(dx * dx + dy * dy));
  const ux = dx / len;
  const uy = dy / len;
  // 30° rotated direction vectors
  const cos30 = Math.cos((Math.PI / 180) * 30);
  const sin30 = Math.sin((Math.PI / 180) * 30);
  const lx = -(ux * cos30 + uy * sin30);
  const ly = -(ux * -sin30 + uy * cos30);
  const rx2 = -(ux * cos30 - uy * sin30);
  const ry2 = -(ux * sin30 + uy * cos30);
  return (
    <svg
      style={{ position: "absolute", inset: 0 }}
      width="100%"
      height="100%"
    >
      <path
        d={path}
        stroke={ink}
        strokeWidth={INK_WIDTH}
        fill="none"
        strokeLinecap="round"
        strokeDasharray={chord}
        strokeDashoffset={chord * (1 - progress)}
        style={{
          filter: glow,
        }}
      />
      {progress > 0.85 ? (
        <g
          opacity={(progress - 0.85) / 0.15}
          stroke={ink}
          strokeWidth={INK_WIDTH}
          strokeLinecap="round"
          fill="none"
        >
          <line
            x1={ex}
            y1={ey}
            x2={ex + lx * headSize}
            y2={ey + ly * headSize}
          />
          <line
            x1={ex}
            y1={ey}
            x2={ex + rx2 * headSize}
            y2={ey + ry2 * headSize}
          />
        </g>
      ) : null}
    </svg>
  );
};
