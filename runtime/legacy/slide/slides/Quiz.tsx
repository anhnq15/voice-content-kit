import type { Caption } from "@remotion/captions";
import React, { useMemo } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import type { QuizData } from "../../schema";
import { CONTENT_BOTTOM_SAFE, shadows, useTheme } from "../theme";

// Quiz slides now opt-in to showing which option is being narrated:
// while the audio reads a token whose normalised text matches an
// option's key (e.g. "A", "B") or matches a unique prefix of an
// option's text, the corresponding card lifts and gains an accent
// glow. Sync is best-effort — if no match in the recent token window
// the cards stay neutral.
//
// Captions/startFrame are sourced from the parent SlideRenderer (this
// file does not yet receive them — they're optional props so existing
// callers don't break). Without captions the highlight is disabled
// and the slide animates exactly like before.
const normalise = (s: string): string =>
  s.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

export const Quiz: React.FC<{
  data: QuizData;
  captions?: Caption[];
  startFrame?: number;
}> = ({ data, captions, startFrame = 0 }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { classic, paper, COLORS, GLASS_STYLE, headingFont, bodyFont, r, border, gloss, glow, fadeUp, popIn } = useTheme();
  // The dark Slide of `classic` draws the cards without the shadow of the other cards.
  const cardShadow = classic && !paper ? undefined : (GLASS_STYLE.boxShadow as string);

  // Pre-compute a canonical match string per option.
  const optionMatch = useMemo(() => {
    return data.options.map((opt) => ({
      key: normalise(opt.key),
      // First 6 normalised chars of the text — "Câu A: kết hợp..."
      // narration tends to read the first words of the option after
      // the letter, so a short prefix is the most reliable matcher
      // without false positives across options.
      textPrefix: normalise(opt.text).slice(0, 6),
    }));
  }, [data.options]);

  const activeIdx = useMemo(() => {
    if (!captions || captions.length === 0) return -1;
    const currentMs = ((startFrame + frame) / fps) * 1000;
    // Look at any token whose start is within the last 600ms so a
    // short letter (e.g. "A") doesn't disappear instantly.
    const window = captions.filter(
      (c) => c.startMs <= currentMs && currentMs - c.startMs < 600,
    );
    if (window.length === 0) return -1;
    for (let i = window.length - 1; i >= 0; i--) {
      const tok = normalise(window[i].text);
      if (!tok) continue;
      // Single-letter token → match key.
      if (tok.length <= 2) {
        const idx = optionMatch.findIndex((m) => m.key === tok);
        if (idx >= 0) return idx;
      }
      // Longer token → match text prefix.
      const idx = optionMatch.findIndex(
        (m) => m.textPrefix.length >= 3 && tok.startsWith(m.textPrefix),
      );
      if (idx >= 0) return idx;
    }
    return -1;
  }, [captions, frame, fps, optionMatch, startFrame]);

  return (
    <AbsoluteFill
      style={{
        fontFamily: bodyFont,
        padding: 80,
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
          fontSize: 80,
          marginBottom: 110,
          lineHeight: 1.1,
          letterSpacing: "-1px",
        }}
      >
        {data.question}
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 28 }}>
        {data.options.map((opt, i) => {
          const isActive = i === activeIdx;
          return (
            <div
              key={opt.key}
              style={{
                ...popIn(frame, fps, 0.4 + i * 0.18),
                ...GLASS_STYLE,
                display: "flex",
                alignItems: "center",
                gap: 32,
                borderRadius: r(32),
                padding: "24px 32px",
                // Active option lifts and gains an accent halo so the
                // viewer's eye snaps to whichever option the voice is
                // describing. Layered on top of the base popIn entrance.
                transform: isActive
                  ? "translateY(-6px) scale(1.02)"
                  : undefined,
                boxShadow: isActive
                  ? shadows(...(cardShadow ? [cardShadow] : []), `0 12px 36px 0 ${glow(0.45)}, inset 0 1px 0 0 ${gloss(0.1)}`)
                  : cardShadow,
                outline: isActive
                  ? `${border(3)}px solid ${COLORS.accent}`
                  : undefined,
              }}
            >
              <span
                style={{
                  color: COLORS.onAccent,
                  background: COLORS.accentGradient,
                  fontWeight: 900,
                  fontSize: 48,
                  width: 84,
                  height: 84,
                  borderRadius: r(20),
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flexShrink: 0,
                  boxShadow: `0 4px 15px ${glow(0.4)}`,
                }}
              >
                {opt.key}
              </span>
              <span
                style={{
                  color: COLORS.text,
                  fontWeight: 700,
                  fontSize: 44,
                  lineHeight: 1.25,
                }}
              >
                {opt.text}
              </span>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
};
