import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Img,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { ImageData } from "../../schema";
import { useTheme } from "../theme";
import { imageMotion } from "../timing";

// The image is held showing the whole picture (+ heading) for ~0.6s — same
// feel as other slides — then a gentle aspect/resolution-aware Ken Burns
// kicks in (see `imageMotion` in ../timing): wide diagrams zoom from the
// whole view and pan left -> right; square/portrait gently zoom + drift.
// A top scrim carries the heading; a bottom scrim guarantees the narration
// caption stays readable over any image. Scrims fade in over the first
// ~8 frames so they don't slap on at frame 0 against the held still.
export const ImageSlide: React.FC<{
  data: ImageData;
  imgW?: number;
  imgH?: number;
  durationInFrames?: number;
}> = ({ data, imgW, imgH, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const { COLORS, headingFont, bodyFont, wordCascade } = useTheme();
  const dur = durationInFrames ?? fps * 6;
  const holdFrames = Math.round(0.3 * fps);
  // Unknown dimensions -> use the frame's (portrait) ratio so it safely
  // shows the whole image (kenburns/contain) rather than guessing a pan.
  const m = imageMotion(
    imgW ?? width,
    imgH ?? height,
    frame,
    dur,
    width,
    height,
    holdFrames,
    data.motion ?? "auto",
  );

  // Scrim fade-in over 8 frames so the gradient overlay doesn't pop on
  // frame 0 of the slide; slides into place during the hold.
  const scrimOpacity = interpolate(frame, [0, 8], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });

  const headingWords = useMemo(
    () => (data.heading ?? "").split(/\s+/).filter(Boolean),
    [data.heading],
  );

  return (
    <AbsoluteFill
      style={{ backgroundColor: COLORS.bg, fontFamily: bodyFont, overflow: "hidden" }}
    >
      {/* Blurred-edge fill — a heavily blurred, scaled-up copy of the
          image fills the entire frame so any letterbox bands inside
          the contained image read as the image's own ambient colour
          instead of stark black. Layered ABOVE the bg colour but
          BELOW the focused image so the focused image always wins.
          Used for both `pan` and `kenburns` modes — costs almost
          nothing because Chromium decodes the source once per frame
          and we share the decode. Faded in over 8 frames for the
          same reason as the scrims. */}
      <Img
        src={staticFile(data.src)}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: "cover",
          transform: "scale(1.18)",
          filter: "blur(38px) brightness(0.55) saturate(1.2)",
          opacity: 0.7 * scrimOpacity,
        }}
      />
      {m.mode === "pan" ? (
        <Img
          src={staticFile(data.src)}
          style={{
            position: "absolute",
            top: 0,
            left: 0,
            width: m.w,
            height: m.h,
            maxWidth: "none",
            transform: `translate(${m.tx}px, ${m.ty}px)`,
          }}
        />
      ) : (
        <Img
          src={staticFile(data.src)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "contain",
            transform: `scale(${m.scale}) translate(${m.txPct}%, ${m.tyPct}%)`,
            transformOrigin: "center center",
          }}
        />
      )}

      {/* Bottom scrim: keeps the narration caption readable over any image */}
      <div
        style={{
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 520,
          background:
            "linear-gradient(0deg, rgba(0,0,0,0.72) 0%, rgba(0,0,0,0.35) 45%, rgba(0,0,0,0) 100%)",
          pointerEvents: "none",
          opacity: scrimOpacity,
        }}
      />

      {data.heading ? (
        <>
          <div
            style={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              height: 460,
              background:
                "linear-gradient(180deg, rgba(0,0,0,0.66) 0%, rgba(0,0,0,0) 100%)",
              pointerEvents: "none",
              opacity: scrimOpacity,
            }}
          />
          {/* Word-cascade heading: same animation language as the
              Title slide so the channel feels consistent. Each word
              fades + lifts in on a tight stagger. */}
          <div
            data-slide-el="heading"
            style={{
              position: "absolute",
              top: 90,
              left: 80,
              right: 80,
              fontFamily: headingFont,
              // White in every style: it lies on the dark scrim over a photo.
              color: "#FFFFFF",
              fontWeight: 900,
              fontSize: 84,
              lineHeight: 1.1,
              letterSpacing: "-1px",
              textShadow: "0 2px 12px rgba(0,0,0,0.6)",
            }}
          >
            {headingWords.map((word, i) => (
              <span
                key={i}
                style={{
                  ...wordCascade(frame, fps, i, 0.1, 0.06),
                  marginRight: 18,
                }}
              >
                {word}
              </span>
            ))}
          </div>
        </>
      ) : null}
    </AbsoluteFill>
  );
};
