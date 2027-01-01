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
// CursorOverlay — renders a small cursor sprite that moves from
// `from` to `to` (iframe page coordinates) over the first ~70% of a
// segment, then either clicks (ripple ring) or just settles.
//
// Coordinate space: the cursor's `from`/`to` points are authored in
// the iframe's own coordinate space (the same space as the bbox).
// We project them through the camera transform so the cursor lands
// at the correct on-screen position regardless of zoom level.
//
// Why a sub-second move: short moves read as intentional UI usage,
// long moves read as a screen recording. The 70% window leaves the
// last 30% of the segment as a "dwell" so the click ripple has time
// to play.
// ────────────────────────────────────────────────────────────────────

const TRAVEL_FRACTION = 0.7;
const RIPPLE_FRACTION = 0.85;
const CURSOR_SIZE = 38;

export const CursorOverlay: React.FC<{
  segments: HtmlTourConfig["segments"];
  windows: SlideWindow[];
  iframeViewport: { w: number; h: number };
  output: { w: number; h: number };
  padding: number;
}> = ({ segments, windows, iframeViewport, output, padding }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens, lit, shade } = useVisualStyle();
  const { mark } = tokens.overrides;

  return (
    <AbsoluteFill style={{ pointerEvents: "none" }}>
      {segments.map((seg, i) => {
        if (!seg.cursor) return null;
        const w = windows[i];
        if (!w) return null;
        if (frame < w.fromFrame) return null;
        if (frame >= w.fromFrame + w.durationInFrames) return null;

        // Camera transform for THIS segment's bbox so cursor space
        // matches the iframe content.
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

        // Travel progress 0 → 1 over the first TRAVEL_FRACTION of the
        // segment. Smoothstep ease so cursor accelerates and decelerates.
        const localFrame = frame - w.fromFrame;
        const travelEnd = w.durationInFrames * TRAVEL_FRACTION;
        const tRaw = Math.max(0, Math.min(1, localFrame / travelEnd));
        const t = tRaw * tRaw * (3 - 2 * tRaw);

        const fx = seg.cursor.from.x;
        const fy = seg.cursor.from.y;
        const exX = seg.cursor.to.x;
        const exY = seg.cursor.to.y;
        const px = fx + (exX - fx) * t;
        const py = fy + (exY - fy) * t;

        // Project iframe-space → output-space.
        const screenX = px * scale + tx;
        const screenY = py * scale + ty;

        // Click ripple — only when seg.cursor.kind = "click" and we
        // are past travelEnd.
        const showRipple =
          seg.cursor.kind !== "hover" &&
          localFrame >= w.durationInFrames * RIPPLE_FRACTION;
        const ripple = showRipple
          ? spring({
              frame:
                localFrame -
                Math.round(w.durationInFrames * RIPPLE_FRACTION),
              fps,
              config: { damping: 20, stiffness: 80, mass: 0.8 },
              durationInFrames: Math.round(0.7 * fps),
            })
          : 0;

        // Subtle settle bounce on the cursor when it lands.
        const settleSec = Math.max(0, localFrame - travelEnd) / fps;
        const settleScale =
          settleSec < 0.25
            ? 1 + Math.sin(settleSec * Math.PI * 4) * 0.08 * (0.25 - settleSec) * 4
            : 1;

        return (
          <React.Fragment key={`cursor-${seg.id}`}>
            {/* Click ripple — drawn at the cursor's destination */}
            {ripple > 0 ? (
              <div
                style={{
                  position: "absolute",
                  left: screenX - 60,
                  top: screenY - 60,
                  width: 120,
                  height: 120,
                  borderRadius: "50%",
                  border: `4px solid ${mark}`,
                  transform: `scale(${0.4 + ripple * 1.4})`,
                  opacity: 1 - ripple,
                  boxShadow: `0 0 24px ${lit(alpha(mark, 0.6))}`,
                }}
              />
            ) : null}
            {/* Cursor sprite. Pure SVG arrow, sized in OUTPUT space
                (no extra scaling — the camera already accounts for
                page zoom via screenX/screenY projection). */}
            <svg
              width={CURSOR_SIZE}
              height={CURSOR_SIZE}
              viewBox="0 0 24 24"
              style={{
                position: "absolute",
                left: screenX,
                top: screenY,
                transform: `translate(-3px, -3px) scale(${settleScale})`,
                filter:
                  `drop-shadow(0 4px 8px ${shade(0.55)}) drop-shadow(0 0 4px ${lit(alpha(mark, 0.55))})`,
              }}
            >
              <path
                d="M3 2 L3 18 L8 13 L11 19 L14 17.5 L11 11.5 L18 11 Z"
                fill="#FFFFFF"
                stroke="#0F172A"
                strokeWidth={1.5}
                strokeLinejoin="round"
              />
            </svg>
          </React.Fragment>
        );
      })}
    </AbsoluteFill>
  );
};
