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
import { fontFamily } from "./slide/fonts";
import { COLORS, GLASS_STYLE } from "./slide/theme";
import { alignCaptionWords } from "./slide/timing";

// Words shown at once in the caption pill. Tighter window keeps the
// pill on a single line at the smaller font size below — wrapping
// caused the pill to balloon over slide content (e.g. covering a
// bottom tile in HtmlTour). Bumped 5 → 6: at SPEED 1.4 + ~2.5wps
// natural pace, a 5-word window flips every ~1.4s which felt
// frantic; 6 buys ~0.3s more dwell while still fitting one line at
// fontSize 44 inside the 92%-wide pill.
const WINDOW = 6;

export const NarrationCaption: React.FC<{
  text: string;
  durationInFrames: number;
  captions: Caption[];
  startFrame: number;
}> = ({ text, durationInFrames, captions, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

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

  // 2. Identify the active word
  const currentMs = ((startFrame + frame) / fps) * 1000;
  const activeIndex = slideWords.findIndex(w => currentMs >= w.startMs && currentMs < w.endMs);
  
  // If no word is exactly active, pick the closest one or stay on the last one
  const safeActiveIndex = activeIndex === -1 
    ? (currentMs < slideWords[0].startMs ? 0 : slideWords.length - 1)
    : activeIndex;

  // 3. Chunking for display
  const windowIndex = Math.floor(safeActiveIndex / WINDOW);
  const shownWords = slideWords.slice(windowIndex * WINDOW, (windowIndex + 1) * WINDOW);

  return (
    <AbsoluteFill
      style={{
        justifyContent: "flex-end",
        alignItems: "center",
        paddingBottom: 220, // Moved up from 120
      }}
    >
      <div
        style={{
          ...GLASS_STYLE,
          maxWidth: "92%",
          borderRadius: 28,
          padding: "16px 32px",
          fontFamily,
          fontWeight: 800,
          fontSize: 44,
          textAlign: "center",
          lineHeight: 1.15,
          // Single-line layout. nowrap + ellipsis-free overflow keeps
          // the pill height fixed at one line; the WINDOW constant
          // above is sized so 5 typical Vietnamese words fit at this
          // font size on a 1080-wide frame. If a future caption set
          // exceeds the line, the surrounding hidden overflow simply
          // clips the tail rather than letting the pill grow vertically
          // and cover slide content.
          display: "flex",
          flexWrap: "nowrap",
          justifyContent: "center",
          alignItems: "center",
          gap: "0 14px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          // Subtle accent halo around the pill so it reads as the
          // "spoken" element on screen. Layered on top of the glass
          // shadow already in GLASS_STYLE.
          boxShadow:
            "0 8px 32px 0 rgba(0, 0, 0, 0.37), inset 0 1px 0 0 rgba(255,255,255,0.08), 0 0 36px rgba(255, 122, 47, 0.18)",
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

          const scale = isActive ? interpolate(spr, [0, 1], [1, 1.15]) : 1;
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
                position: "relative",
                // Active word gets a soft accent halo so the eye
                // locks onto the word being spoken even before the
                // colour shift fully resolves.
                textShadow: isActive
                  ? "0 0 18px rgba(255, 122, 47, 0.55)"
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
