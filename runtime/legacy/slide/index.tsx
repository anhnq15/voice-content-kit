import type { Caption } from "@remotion/captions";
import React from "react";
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  Sequence,
  staticFile,
  useCurrentFrame,
} from "remotion";
import type { SlideVideoConfig } from "../schema";
import { AvatarOverlay } from "./AvatarOverlay";
import { NarrationCaption } from "../NarrationCaption";
import { SlideRenderer } from "./SlideRenderer";
import { usePaper } from "./paperTheme";
import { useTheme } from "./theme";
import type { SlideWindow } from "./timing";
import { Watermark } from "../shared/Watermark";
import defaultBranding from "../data/branding.json";
import { ConfettiBurst } from "../shared/ConfettiBurst";
import { EndCardCTA } from "../shared/EndCardCTA";
import { LowerThird } from "../shared/LowerThird";
import { ProgressBar } from "../shared/ProgressBar";
import { TopicChipRail } from "../shared/TopicChipRail";
import { OVERLAP_FRAMES, SlideTransition } from "./SlideTransition";
import { AmbientBackground } from "./AmbientBackground";
import { SlideTemplateContext, getSlideTemplate } from "./templates";
import { BrowserIntro, browserIntroFrames } from "../shared/BrowserIntro";

// Kit port of legacy src/SlideVideo/index.tsx (87f26b2). The composition body
// is unchanged; see runtime/legacy/NOTICE.md for the list of kit changes
// (no metadata/preview helpers, no audio elements, branding from the kit).

// Cross-dissolve the end-card video INTO the timeline. Since the last
// slide now extends OVERLAP_FRAMES past `slidesTotalFrames` and fades
// out on top, the end-card needs to fade in over the same window so
// the two layers blend instead of one popping in. After the overlap
// it just plays at full opacity. Frame-driven, no CSS transitions.
const EndCardCrossFade: React.FC<{ children: React.ReactNode }> = ({
  children,
}) => {
  const frame = useCurrentFrame();
  const opacity = Math.max(0, Math.min(1, frame / OVERLAP_FRAMES));
  return <AbsoluteFill style={{ opacity }}>{children}</AbsoluteFill>;
};

// White flash at the slide → end-card hand-off. Bell over a 7-frame
// window centred on the boundary, peaking at ~0.6 opacity. Reads as a
// deliberate "punch out" cut, not a wash. Previously ±2 frames @ 0.35
// — too short and too dim to register at TikTok scroll speed, so the
// transition looked like a soft dissolve instead of a cut. Sits in
// its own zIndex band above everything during the dissolve.
const END_CARD_FLASH_HALF = 3; // frames either side of boundary
const END_CARD_FLASH_PEAK = 0.6;
const EndCardFlash: React.FC<{ boundaryLocalFrame: number }> = ({
  boundaryLocalFrame,
}) => {
  const frame = useCurrentFrame();
  const dist = Math.abs(frame - boundaryLocalFrame);
  if (dist > END_CARD_FLASH_HALF) return null;
  const t = 1 - dist / END_CARD_FLASH_HALF; // 1 at boundary, 0 at edges
  const opacity = t * END_CARD_FLASH_PEAK;
  return (
    <AbsoluteFill
      style={{
        backgroundColor: "#FFFFFF",
        opacity,
        pointerEvents: "none",
      }}
    />
  );
};

type KitSlide = SlideVideoConfig["slides"][number] | { id: string; type: string; narration: string; [key: string]: unknown };

export type SlideVideoProps = {
  config: SlideVideoConfig & {
    // Kit: the channel label, avatar and background come from the template.
    branding?: { label?: string; avatar?: string; background?: string; endVideo?: string;
      // Kit: a run with a brand of its own places its logo and shows its end video without text.
      branded?: boolean; logo?: { x: number; y: number } };
    slides: KitSlide[];
  };
  windows: SlideWindow[];
  slidesTotalFrames: number;
  endVideoFrames: number;
  captions: Caption[];
  imageDims: Record<string, { w: number; h: number }>;
  // Kit: draws slide types legacy does not have (the three-card flow).
  renderKitSlide?: (slide: KitSlide, window: SlideWindow) => React.ReactNode;
  // Kit: presenter layer drawn above each slide (Chibi in the presenter zone).
  renderPresenter?: (slide: KitSlide, index: number, window: SlideWindow) => React.ReactNode;
  // Kit: caption bounds in the portrait frame.
  captionBox?: { left: number; width: number; bottom: number };
};

export const WIDTH = 1080;
export const HEIGHT = 1920;

// Kit: the end card is the template's outro, when it has one.
const endVideoFor = (config: SlideVideoProps["config"]): string | undefined =>
  config.branding?.endVideo || undefined;

export const SlideVideo: React.FC<SlideVideoProps> = ({
  config,
  windows,
  slidesTotalFrames,
  endVideoFrames,
  captions,
  imageDims,
  renderKitSlide,
  renderPresenter,
  captionBox,
}) => {
  // Fallbacks ensure branding never disappears; the global default
  // (src/data/branding.json) is editable in the UI Settings tab.
  const avatar = config.branding?.avatar || defaultBranding.avatar;
  const label = config.branding?.label || defaultBranding.label;
  const background = config.branding?.background;
  const endVideo = endVideoFor(config);
  const branded = Boolean(config.branding?.branded);
  // Kit: above every slide (10 + i), below the browser intro (100).
  const topLayer = 10 + config.slides.length;
  const captionsOn = config.captions.enabled;
  const introFrames = browserIntroFrames(config.browserIntro, config.fps);
  const bodyFrames = Math.max(introFrames, slidesTotalFrames) + endVideoFrames;

  const { tokens, COLORS } = useTheme();
  const { paperCanvas } = usePaper();
  const tpl = getSlideTemplate(config.template);
  const paperMode = config.visualStyle === "mixed" || config.visualStyle === "stickman";

  return (
    <SlideTemplateContext.Provider value={tpl}>
      <AbsoluteFill style={paperMode ? paperCanvas : { backgroundColor: COLORS.bg }}>
        {config.browserIntro && introFrames > 0 ? (
          <Sequence durationInFrames={introFrames} style={{ zIndex: 100 }}>
            <BrowserIntro
              intro={config.browserIntro}
              theme={config.template}
              durationInFrames={introFrames}
            />
          </Sequence>
        ) : null}
        <Sequence durationInFrames={bodyFrames}>
          <AbsoluteFill
            style={paperMode ? paperCanvas : {
              backgroundColor: COLORS.bg,
              background: COLORS.bgGradient,
            }}
          >
            {/* Global dimmed background behind every slide. The blur + brightness
          are pre-baked into 916-bg.jpg so we never run a 16px filter on a
          full-screen image every frame (regenerate: ffmpeg -i 916.png -vf
          "scale=540:-2,gblur=sigma=10,colorchannelmixer=rr=.62:gg=.62:bb=.62"
          -q:v 5 public/916-bg.jpg). */}
            {!paperMode && <AbsoluteFill style={{ zIndex: 0, overflow: "hidden" }}>
              {/* Kit: the template's background asset (legacy 916-bg.jpg) when it has one. */}
              {background ? <Img
                src={staticFile(background)}
                style={{
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  transform: "scale(1.06)",
                }}
              /> : null}
              <AbsoluteFill
                style={{ backgroundColor: tokens.overrides.backdrop.scrim }}
              />
              {/* Slow-drifting gradient blobs above the static photo so the
            backdrop is alive without competing with the slide content.
            Frame-driven (no CSS @keyframes) — see AmbientBackground.tsx
            Reactive intensity hooked to caption tokens so the bg gently
            swells while narration is being read. */}
              <AmbientBackground captions={captions} />
            </AbsoluteFill>}

            {avatar ? (
              <Sequence
                durationInFrames={branded ? slidesTotalFrames : slidesTotalFrames + endVideoFrames}
                style={{ zIndex: branded ? topLayer : 15 }} // faint watermark above slides
              >
                <AvatarOverlay src={avatar} position={config.branding?.logo} />
              </Sequence>
            ) : null}

            {/* Kit: narration and background music are mixed by ffmpeg after the render. */}

            {/* Slim top-edge progress bar over the slides only — the
          end-card already signals "done" so we don't carry the bar
          into it. zIndex 16 sits above slide content (10..) and the
          avatar (15) but below the end-card (20) and captions (within
          their own Sequence). */}
            <Sequence
              durationInFrames={slidesTotalFrames}
              style={{ zIndex: 16 }}
            >
              <ProgressBar totalFrames={slidesTotalFrames} />
            </Sequence>

            {/* Topic chip marquee just under the progress bar. Drives off
          tiktokMetadata.hashtags so each content reuses the same
          authored tags. Skipped when no hashtags. */}
            {config.tiktokMetadata?.hashtags?.length ? (
              <Sequence
                durationInFrames={slidesTotalFrames}
                style={{ zIndex: 17 }}
              >
                <TopicChipRail
                  hashtags={config.tiktokMetadata.hashtags}
                  totalFrames={slidesTotalFrames}
                />
              </Sequence>
            ) : null}

            {/* TV-style namecard for the first ~3s of the composition.
          Slides in from the left and out, so it never overlaps with
          the rest of the video. */}
            {label ? (
              <Sequence
                durationInFrames={slidesTotalFrames}
                style={{ zIndex: 18 }}
              >
                <LowerThird handle={label} bottom={captionBox && captionBox.bottom + 240} />
              </Sequence>
            ) : null}

            {config.slides.map((slide, i) => {
              const w = windows[i];
              if (!w || w.durationInFrames <= 0) {
                return null;
              }
              const isLastSlide = i === config.slides.length - 1;
              const hasEndVideo = endVideo && endVideoFrames > 0;
              // Slide is "last in the visual chain" only when there is no
              // end-card after it. With an end-card, the last slide also
              // gets an exit fade so it cross-dissolves into the end-card.
              const isLast = isLastSlide && !hasEndVideo;
              // Extend the rendering window of every slide that has
              // something following it (next slide OR end-card) by
              // OVERLAP_FRAMES so it visually lingers past its audio
              // boundary. The SlideTransition wrapper drives the
              // cross-fade envelope over that overlap window. The Sequence
              // start (`from`) and the audio/caption windows in
              // `windows[]` are unchanged — only the visual tail is
              // extended. Stacking zIndex by `i` keeps the later slide on
              // top during the overlap.
              const renderDuration = isLast
                ? w.durationInFrames
                : w.durationInFrames + OVERLAP_FRAMES;
              const caption = captionsOn ? (
                <NarrationCaption
                  text={slide.narration}
                  durationInFrames={w.durationInFrames}
                  captions={captions}
                  startFrame={w.fromFrame}
                  bottom={captionBox?.bottom}
                />
              ) : null;
              return (
                <Sequence
                  key={slide.id}
                  from={w.fromFrame}
                  durationInFrames={renderDuration}
                  style={{ zIndex: 10 + i }} // ABOVE avatar; later slides on top during overlap
                >
                  <SlideTransition
                    durationInFrames={renderDuration}
                    seed={slide.id}
                    motion={slide.motion}
                    isFirst={i === 0}
                    isLast={isLast}
                  >
                    {/* Kit: data-slide-kind names the slide type drawn in this window. */}
                    <AbsoluteFill data-slide-kind={slide.type} data-slide-id={slide.id}>
                      {renderKitSlide?.(slide, w) ?? (
                        <SlideRenderer
                          slide={slide as SlideVideoConfig["slides"][number]}
                          visualStyle={config.visualStyle}
                          durationInFrames={w.durationInFrames}
                          imageDims={imageDims[slide.id]}
                          captions={captions}
                          startFrame={w.fromFrame}
                        />
                      )}
                    </AbsoluteFill>
                  </SlideTransition>
                  {label ? <Watermark seed={slide.id} text={label} /> : null}
                  {/* Celebration burst — opt-in for slides whose theme reads
                as a positive event ("release") or for `stat` slides
                that report a milestone. Particles are deterministic
                from `slide.id` so re-renders match exactly. */}
                  {!paperMode && (slide.theme === "release" ||
                  (slide.type === "stat" &&
                    slide.theme !== "breaking" &&
                    slide.theme !== "warning")) ? (
                    <ConfettiBurst seed={slide.id} />
                  ) : null}
                  {renderPresenter?.(slide, i, w)}
                  {caption && (
                    <Sequence durationInFrames={w.durationInFrames} layout="none">
                      {captionBox ? (
                        <div style={{ position: "absolute", top: 0, bottom: 0, left: captionBox.left, width: captionBox.width }}>
                          {caption}
                        </div>
                      ) : caption}
                    </Sequence>
                  )}
                </Sequence>
              );
            })}

            {endVideo && endVideoFrames > 0 ? (
              <Sequence
                from={slidesTotalFrames}
                durationInFrames={endVideoFrames}
                style={{ zIndex: branded ? topLayer + 1 : 20 }} // TOP layer for ending
              >
                {/* Kit: a branded run cuts to the clip and shows it as it is, like Frame and Tour. */}
                {branded ? <OffthreadVideo src={staticFile(endVideo)} muted style={{ width: "100%", height: "100%" }} /> : (
                  <EndCardCrossFade>
                    <OffthreadVideo src={staticFile(endVideo)} muted />
                  </EndCardCrossFade>
                )}
              </Sequence>
            ) : null}

            {/* End-card CTA overlay — sits on top of the end-card video for
          the second half of its duration, telling the viewer to follow
          the channel. Frame-driven slide-in + bobbing arrow. */}
            {!branded && endVideo && endVideoFrames > 0 ? (
              <Sequence
                from={slidesTotalFrames}
                durationInFrames={endVideoFrames}
                style={{ zIndex: 22 }}
              >
                <EndCardCTA totalFrames={endVideoFrames} />
              </Sequence>
            ) : null}

            {/* Punch-out flash centred on the slide → end-card boundary.
          Mounted from a few frames before the boundary through a few
          frames after, since EndCardFlash bell-shapes its own opacity
          and only renders inside the half-window. */}
            {!branded && endVideo && endVideoFrames > 0 ? (
              <Sequence
                from={Math.max(0, slidesTotalFrames - END_CARD_FLASH_HALF)}
                durationInFrames={END_CARD_FLASH_HALF * 2 + 1}
                style={{ zIndex: 25 }}
              >
                <EndCardFlash boundaryLocalFrame={END_CARD_FLASH_HALF} />
              </Sequence>
            ) : null}
          </AbsoluteFill>
        </Sequence>
      </AbsoluteFill>
    </SlideTemplateContext.Provider>
  );
};
