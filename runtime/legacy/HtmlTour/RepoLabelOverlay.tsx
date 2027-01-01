// src/HtmlTour/RepoLabelOverlay.tsx

import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type { HtmlTourConfig } from "../schema.tour";
import type { SlideWindow } from "../slide/timing";
import { fontFamily } from "../slide/fonts";
import { useTheme } from "../slide/theme";
import { useVisualStyle } from "../slide/visual-style";

// Persistent "#N · owner/repo" tag rendered at the top of the frame
// for every segment whose scene is `repo<N>` (and where the tour
// config's `repoLabels[N]` is populated). The tag fades in over a
// few frames at scene boundaries so adjacent segments inside the
// same scene swap labels invisibly.
//
// Lives ABOVE the camera + iframe but BELOW captions and the avatar
// — z-index 13 in HtmlTour. Pointer-events: none so Remotion
// Studio interaction passes through to the camera.
//
// Why a fixed top-edge slot instead of in-tile text: the saved
// GitHub repo HTML is busy and can't be modified; the user-built
// default page focuses on tile content, not navigation. A separate
// overlay layer means the label is reliably visible over BOTH page
// types without polluting their layouts.

const SCENE_RE = /^repo(\d{1,2})$/;

type LabelHit = {
  rank: number;
  owner: string;
  repo: string;
};

function pickLabel(
  segments: HtmlTourConfig["segments"],
  windows: SlideWindow[],
  repoLabels: HtmlTourConfig["repoLabels"],
  frame: number,
): LabelHit | null {
  if (!repoLabels) return null;
  for (let i = 0; i < segments.length; i++) {
    const w = windows[i];
    if (!w) continue;
    if (frame < w.fromFrame) break;
    if (frame >= w.fromFrame + w.durationInFrames) continue;
    const seg = segments[i];
    const m = seg.scene && seg.scene.match(SCENE_RE);
    if (!m) return null;
    const rank = Number(m[1]);
    const label = repoLabels[String(rank)];
    if (!label) return null;
    return { rank, owner: label.owner, repo: label.repo };
  }
  return null;
}

export const RepoLabelOverlay: React.FC<{
  segments: HtmlTourConfig["segments"];
  windows: SlideWindow[];
  repoLabels: HtmlTourConfig["repoLabels"];
}> = ({ segments, windows, repoLabels }) => {
  const frame = useCurrentFrame();
  const { COLORS } = useTheme();
  const { tokens, shade, gloss, halo } = useVisualStyle();
  const hit = pickLabel(segments, windows, repoLabels, frame);
  if (!hit) return null;

  // Fade in over the first 8 frames of each label appearance. We
  // detect "fresh appearance" by walking back from the current
  // segment to find when this rank first became active in a
  // contiguous run; before that frame, opacity ramps from 0 to 1.
  // (Rank stays the same across consecutive same-rank segments, so
  // the label sits steady through the whole repo<N> scene.)
  const startFrame = (() => {
    for (let i = 0; i < segments.length; i++) {
      const w = windows[i];
      if (!w) continue;
      const scene = segments[i].scene;
      if (!scene) continue;
      const m = scene.match(SCENE_RE);
      if (!m || Number(m[1]) !== hit.rank) continue;
      // First segment of this rank.
      return w.fromFrame;
    }
    return frame;
  })();
  const FADE_FRAMES = 8;
  const localFrame = Math.max(0, frame - startFrame);
  const opacity = Math.min(1, localFrame / FADE_FRAMES);

  return (
    <AbsoluteFill
      style={{
        pointerEvents: "none",
        justifyContent: "flex-start",
        alignItems: "center",
        opacity,
      }}
    >
      <div
        style={{
          marginTop: 70,
          padding: "16px 36px",
          borderRadius: 999,
          backgroundColor: tokens.overrides.overlay.card,
          border: `2px solid ${COLORS.accent}`,
          boxShadow:
            `0 8px 32px 0 ${shade(0.55)}, inset 0 1px 0 0 ${gloss(0.1)}, 0 0 36px ${halo(0.3)}`,
          fontFamily,
          fontWeight: 800,
          fontSize: 36,
          letterSpacing: "0.5px",
          color: COLORS.text,
          display: "flex",
          alignItems: "center",
          gap: 12,
          maxWidth: "92%",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        <span
          style={{
            color: COLORS.accent,
            fontWeight: 900,
            fontSize: 38,
          }}
        >
          #{hit.rank}
        </span>
        <span style={{ opacity: 0.5 }}>·</span>
        <span style={{ color: COLORS.text }}>
          {hit.owner}
          <span style={{ opacity: 0.55 }}>/</span>
          {hit.repo}
        </span>
      </div>
    </AbsoluteFill>
  );
};
