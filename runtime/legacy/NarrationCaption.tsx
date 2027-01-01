import type { Caption } from "@remotion/captions";
import React, { useMemo } from "react";
import {
  AbsoluteFill,
  interpolate,
  interpolateColors,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import { shadows, useTheme } from "./slide/theme";
import { alignCaptionWords } from "./slide/timing";

// Group words into stable pages while the highlight follows the narration.
const WINDOW = 6;

export const NarrationCaption: React.FC<{
  text: string;
  durationInFrames: number;
  captions: Caption[];
  startFrame: number;
  bottom?: number;
}> = ({ text, durationInFrames, captions, startFrame, bottom = 220 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { tokens, COLORS, GLASS_STYLE, bodyFont, r, shade, gloss, glow, shadow } = useTheme();

  // Caption words ALWAYS come from the narration; Whisper tokens (if any)
  // only lend timing within this slide's window.
  const slideWords = useMemo(() => {
    const winStartMs = (startFrame / fps) * 1000;
    const winEndMs = ((startFrame + durationInFrames) / fps) * 1000;
    const words = text.trim().split(/\s+/).filter(Boolean);
    const toks = captions
      .filter((c) => c.startMs >= winStartMs - 50 && c.startMs < winEndMs)
      .map((c) => ({ startMs: c.startMs, endMs: c.endMs }));
    return alignCaptionWords(words, toks, winStartMs, winEndMs);
  }, [captions, text, startFrame, durationInFrames, fps]);

  if (slideWords.length === 0) return null;

  // Keep the last started word highlighted during any pause between cues.
  const currentMs = ((startFrame + frame) / fps) * 1000;
  const safeActiveIndex = Math.max(0, slideWords.findLastIndex((word) => currentMs >= word.startMs));

  // Show the page containing the active word.
  const windowIndex = Math.floor(safeActiveIndex / WINDOW);
  const shownWords = slideWords.slice(windowIndex * WINDOW, (windowIndex + 1) * WINDOW);

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        paddingBottom: bottom,
        containerType: "inline-size",
      }}
    >
      <div data-narration-caption
        style={{
          ...GLASS_STYLE,
          backgroundColor: tokens.overrides.overlay.caption,
          boxSizing: "border-box",
          maxWidth: "100%",
          borderRadius: r(28),
          padding: "16px 32px",
          fontFamily: bodyFont,
          fontWeight: 800,
          fontSize: 44,
          textAlign: "center",
          lineHeight: 1.15,
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "center",
          alignItems: "center",
          gap: "4px 14px",
          // Subtle accent halo around the pill so it reads as the
          // "spoken" element on screen. Layered on top of the glass
          // shadow already in GLASS_STYLE.
          boxShadow: shadows(
            shadow(`0 8px 32px 0 ${shade(0.37)}, inset 0 1px 0 0 ${gloss(0.08)}`),
            `0 0 36px ${glow(0.18)}`,
          ),
        }}
      >
        {shownWords.map((word, i) => {
          const absoluteIdx = windowIndex * WINDOW + i;
          const isActive = absoluteIdx === safeActiveIndex;
          
          // Bouncy spring for the active word
          const spr = spring({
            frame: (currentMs - word.startMs) * fps / 1000,
            fps,
            config: { damping: 10, stiffness: 120 },
            durationInFrames: 15,
          });

          const scale = isActive ? interpolate(spr, [0, 1], [1, 1.08]) : 1;
          // Frame-driven color ease (CSS transitions don't render in
          // Remotion): the active word eases dim -> accent via the same
          // spring that scales it; spoken/upcoming words stay static.
          const color = isActive
            ? interpolateColors(spr, [0, 1], [COLORS.dim, COLORS.accent])
            : absoluteIdx < safeActiveIndex
              ? COLORS.text
              : COLORS.dim;
          const opacity = absoluteIdx < safeActiveIndex ? 0.7 : 1;

          // Karaoke fill: when this word is active, a bright fill
          // sweeps left → right across the word's letters in lockstep
          // with how far through the word's duration the audio is.
          // Implemented as background-clip: text on a hard-edge
          // gradient so the fill is character-shaped.
          let karaokeStyle: React.CSSProperties | null = null;
          if (isActive) {
            const wordSpan = Math.max(60, word.endMs - word.startMs);
            const fillPct = Math.max(
              0,
              Math.min(1, (currentMs - word.startMs) / wordSpan),
            );
            const stop = fillPct * 100;
            karaokeStyle = {
              backgroundImage: `linear-gradient(90deg, ${COLORS.text} 0%, ${COLORS.text} ${stop}%, transparent ${stop + 0.01}%, transparent 100%)`,
              WebkitBackgroundClip: "text",
              backgroundClip: "text",
              color: "transparent",
            };
          }

          return (
            <span
              key={`${word.text}-${absoluteIdx}`}
              style={{
                color,
                opacity,
                transform: `scale(${scale})`,
                display: "inline-block",
                minWidth: 0,
                maxWidth: "100%",
                // Give long names space at a smaller size before allowing a break.
                fontSize: `clamp(24px, ${120 / word.text.length}cqw, 44px)`,
                overflowWrap: "anywhere",
                position: "relative",
                // Active word gets a soft accent halo so the eye
                // locks onto the word being spoken even before the
                // colour shift fully resolves.
                textShadow: isActive
                  ? `0 0 18px ${glow(0.55)}`
                  : undefined,
              }}
            >
              {/* Base layer — colour eases via the spring above. The
                  karaoke fill is drawn as a sibling overlay so the
                  text underneath stays visible even where the fill
                  hasn't reached yet. */}
              <span style={{ position: "relative" }}>{word.text}</span>
              {karaokeStyle ? (
                <span
                  aria-hidden
                  style={{
                    ...karaokeStyle,
                    position: "absolute",
                    inset: 0,
                    pointerEvents: "none",
                  }}
                >
                  {word.text}
                </span>
              ) : null}
            </span>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
