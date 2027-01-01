// Generated Tours (9:16 tile pages) drawn by the legacy HtmlTour presentation
// layer, ported from create-video-from-md/my-ai-news-video at 87f26b2 into
// runtime/legacy (see runtime/legacy/NOTICE.md). This file only adapts kit
// render props to the props of those components; it adds no visuals.
import React from 'react';
import { AbsoluteFill, OffthreadVideo, Sequence, staticFile, useCurrentFrame } from 'remotion';
import { cameraAtFrame, shutterBell, SHUTTER_PEAK_OPACITY, pickActiveSegmentIdx, transitionInfoAtFrame } from './legacy/HtmlTour/focus-math';
import { TourPresenter } from './presenter.jsx';
import { boxOnScreen } from './tour-presenter.mjs';
import { CameraStage } from './legacy/HtmlTour/CameraStage';
import { CursorOverlay } from './legacy/HtmlTour/CursorOverlay';
import { AnnotationInk } from './legacy/HtmlTour/AnnotationInk';
import { RepoLabelOverlay } from './legacy/HtmlTour/RepoLabelOverlay';
import { NarrationCaption } from './legacy/NarrationCaption';
import { AvatarOverlay } from './legacy/slide/AvatarOverlay';
import { BrowserIntro, browserIntroFrames } from './legacy/shared/BrowserIntro';
import { EndCardCTA } from './legacy/shared/EndCardCTA';
import { ProgressBar } from './legacy/shared/ProgressBar';
import { TopicChipRail } from './legacy/shared/TopicChipRail';
import { Watermark } from './legacy/shared/Watermark';
import { useVisualStyle, VisualStyleProvider } from './legacy/slide/visual-style';
import { captionTokens, LEGACY_OUTPUT, legacyWindows } from './legacy-timeline.mjs';

export { LEGACY_OUTPUT, legacyWindows };

const bboxOf = ({ x, y, width, height }) => ({ x, y, w: width, h: height });

/**
 * Kit addition (presenter zone, Task 1.6): Chibi stands in PRESENTER_ZONE.chibi
 * and points at the box measured for chibi.highlight.targetId, seen through the
 * same camera transform CameraStage applies.
 */
function LegacyPresenter({ scenes, segments, viewport, padding, transitionFrames, fps, kenBurns, renderer, assets, style, zone }) {
  const frame = useCurrentFrame();
  const index = pickActiveSegmentIdx(frame, segments);
  const scene = scenes[index];
  if (!scene?.chibi) return null;
  const transform = cameraAtFrame(frame, segments, { viewport, output: LEGACY_OUTPUT, padding, transitionFrames, fps, kenBurns });
  const box = scene.chibi.box;
  const screen = box && boxOnScreen({ x: scene.focus.x + box.x, y: scene.focus.y + box.y, width: box.width, height: box.height }, transform);
  const transition = transitionInfoAtFrame(frame, segments, transitionFrames);
  const shutter = transition.kind === 'none' ? 0 : shutterBell(transition.progress) * SHUTTER_PEAK_OPACITY[transition.kind];
  return <TourPresenter cue={scene.chibi} zone={zone} renderer={renderer} assets={assets} style={style} shutter={shutter} unit={1}
    highlight={screen && { left: screen.x, top: screen.y, width: screen.width, height: screen.height }} />;
}

/** `styleTokens` and `styleFonts` are those of the visual style; without them everything draws `classic`. */
export function LegacyTour({ styleTokens, styleFonts, style, ...props }) {
  // As in editorial-slides.jsx: a style brings its own presenter color.
  const presenterStyle = { ...style, accent: styleTokens?.overrides.presenter ?? style?.accent };
  return <VisualStyleProvider tokens={styleTokens} faces={styleFonts}>
    <Tour {...props} style={presenterStyle} />
  </VisualStyleProvider>;
}

function Tour({ scenes, camera, timing, cues, assets, branding, topics, repoLabels, browserIntro, outro, renderer, style, presenterZone }) {
  const { shutter } = useVisualStyle().tokens.overrides.tour;
  const { fps } = timing;
  const windows = legacyWindows(scenes, timing);
  const segmentsTotalFrames = timing.totalFrames;
  const endVideoFrames = outro?.frames ?? 0;
  const viewport = { w: scenes[0].viewport.width, h: scenes[0].viewport.height };
  const htmlPage = `kit-tour/${scenes[0].page}.html`;
  const padding = camera.padding ?? 0;
  const segments = scenes.map((scene, index) => ({
    id: scene.id, bbox: bboxOf(scene.focus), startFrame: windows[index].fromFrame,
    durationInFrames: windows[index].durationInFrames, scene: scene.group, motion: scene.motion,
    selector: scene.focus.selector, emphasis: scene.emphasis, lineFocus: scene.lineFocus,
  }));
  // The shape CursorOverlay, AnnotationInk and RepoLabelOverlay read from a legacy tour config.
  const legacySegments = scenes.map((scene) => ({
    id: scene.id, scene: scene.group, focus: { bbox: bboxOf(scene.focus) },
    ...(scene.cursor && { cursor: scene.cursor }), ...(scene.annotation && { annotation: scene.annotation }),
  }));
  const tokens = captionTokens(cues, timing);
  const introFrames = browserIntroFrames(browserIntro, fps);
  const intro = browserIntro ? { ...browserIntro, page: browserIntro.page ?? htmlPage } : undefined;
  const avatar = branding?.avatar;
  const bodyFrames = Math.max(introFrames, segmentsTotalFrames) + endVideoFrames;
  const presenting = Boolean(renderer?.chibi && presenterZone && scenes.some(({ chibi }) => chibi));
  const transitionFrames = Math.round((camera.transitionMs / 1000) * fps);
  return (
    <AbsoluteFill style={{ backgroundColor: shutter }}>
      {intro && introFrames > 0 ? (
        <Sequence durationInFrames={introFrames} style={{ zIndex: 100 }}>
          <BrowserIntro intro={intro} theme={camera.theme ?? 'repo'} durationInFrames={introFrames} />
        </Sequence>
      ) : null}
      <Sequence durationInFrames={bodyFrames}>
        <AbsoluteFill style={{ backgroundColor: shutter }}>
          {avatar ? (
            <Sequence durationInFrames={segmentsTotalFrames + endVideoFrames} style={{ zIndex: 15 }}>
              <AvatarOverlay src={avatar} position={branding.logo} />
            </Sequence>
          ) : null}
          <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 16 }}>
            <ProgressBar totalFrames={segmentsTotalFrames} />
          </Sequence>
          <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 10 }}>
            <CameraStage htmlPage={htmlPage} iframeViewport={viewport} segments={segments}
              transitionFrames={transitionFrames} padding={padding} fps={fps}
              kenBurns={camera.kenBurns} theme={camera.theme ?? 'repo'} />
          </Sequence>
          <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 14 }}>
            <CursorOverlay segments={legacySegments} windows={windows} iframeViewport={viewport}
              output={LEGACY_OUTPUT} padding={padding} />
          </Sequence>
          <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 14 }}>
            <AnnotationInk segments={legacySegments} windows={windows} iframeViewport={viewport}
              output={LEGACY_OUTPUT} padding={padding} />
          </Sequence>
          {topics?.length ? (
            <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 17 }}>
              <TopicChipRail hashtags={topics} totalFrames={segmentsTotalFrames} />
            </Sequence>
          ) : null}
          {/* The z-index isolates the blend mode of Watermark. A branded run repeats it here, so the label shows on light pages. */}
          {branding?.label ? scenes.map((scene, index) => windows[index].durationInFrames > 0 ? (
            <Sequence key={`watermark-${scene.id}`} from={windows[index].fromFrame}
              durationInFrames={windows[index].durationInFrames} style={{ zIndex: 11, ...(branding.branded && { mixBlendMode: 'difference' }) }}>
              <Watermark seed={scene.id} text={branding.label} />
            </Sequence>
          ) : null) : null}
          {cues.length ? scenes.map((scene, index) => windows[index].durationInFrames > 0 ? (
            <Sequence key={`caption-${scene.id}`} from={windows[index].fromFrame}
              durationInFrames={windows[index].durationInFrames} style={{ zIndex: 12 }}>
              {presenting ? (
                // With Chibi the caption moves right of the presenter (PRESENTER_ZONE.caption).
                <div style={{ position: 'absolute', top: 0, bottom: 0, left: presenterZone.caption.x, width: presenterZone.caption.width }}>
                  <NarrationCaption text={scene.narration} durationInFrames={windows[index].durationInFrames}
                    captions={tokens} startFrame={windows[index].fromFrame} />
                </div>
              ) : (
                <NarrationCaption text={scene.narration} durationInFrames={windows[index].durationInFrames}
                  captions={tokens} startFrame={windows[index].fromFrame} />
              )}
            </Sequence>
          ) : null) : null}
          {presenting ? (
            <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 14 }}>
              <LegacyPresenter scenes={scenes} segments={segments} viewport={viewport} padding={padding}
                transitionFrames={transitionFrames} fps={fps} kenBurns={camera.kenBurns} renderer={renderer}
                assets={assets} style={style} zone={presenterZone} />
            </Sequence>
          ) : null}
          {repoLabels && Object.keys(repoLabels).length > 0 ? (
            <Sequence durationInFrames={segmentsTotalFrames} style={{ zIndex: 13 }}>
              <RepoLabelOverlay segments={legacySegments} windows={windows} repoLabels={repoLabels} />
            </Sequence>
          ) : null}
          {outro && endVideoFrames > 0 ? (
            <Sequence from={segmentsTotalFrames} durationInFrames={endVideoFrames} style={{ zIndex: 20 }}>
              <OffthreadVideo src={staticFile(outro.src)} muted style={outro.plain ? { width: '100%', height: '100%' } : undefined} />
            </Sequence>
          ) : null}
          {/* A run with a brand shows its clip as it is: the kit cannot know what the clip already says. */}
          {outro && !outro.plain && endVideoFrames > 0 ? (
            <Sequence from={segmentsTotalFrames} durationInFrames={endVideoFrames} style={{ zIndex: 22 }}>
              <EndCardCTA totalFrames={endVideoFrames} handle={branding?.label || undefined} />
            </Sequence>
          ) : null}
        </AbsoluteFill>
      </Sequence>
    </AbsoluteFill>
  );
}
