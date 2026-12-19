// Slides drawn by the legacy SlideVideo, ported from
// create-video-from-md/my-ai-news-video at 87f26b2 into runtime/legacy/slide
// (see runtime/legacy/NOTICE.md). This file adapts kit render props through
// planToSlideProps and adds the kit-only flow slide.
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { AbsoluteFill, Composition, continueRender, delayRender, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { SlideVideo } from './legacy/slide/index';
import { planToSlideProps } from './legacy/slide/adapter.mjs';
import { FlowSlide } from './slide-flow.jsx';
import { LEGACY_OUTPUT } from './legacy-timeline.mjs';

/** Natural size of every image slide, as legacy read it with getImageDimensions (drives ImageSlide's Ken Burns mode). */
function useImageDims(slides) {
  const images = slides.filter(({ type, data }) => type === 'image' && data?.src);
  const key = images.map(({ id, data }) => `${id}=${data.src}`).join('|');
  const [state, setState] = useState(() => ({ key: '', dims: {} }));
  const [handle] = useState(() => (images.length ? delayRender('Measure slide images') : null));
  useEffect(() => {
    if (!images.length) return undefined;
    let live = true;
    Promise.all(images.map(({ id, data }) => new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve([id, { w: image.naturalWidth, h: image.naturalHeight }]);
      image.onerror = () => resolve(null);
      image.src = staticFile(data.src);
    }))).then((entries) => {
      if (live) setState({ key, dims: Object.fromEntries(entries.filter(Boolean)) });
      continueRender(handle);
    });
    return () => { live = false; };
  }, [key]);
  return state.dims;
}

/** Render probe: with props.probe, log the slide kind drawn at each frame for tests (runtime/render.mjs collects it). */
function SlideProbe() {
  const frame = useCurrentFrame();
  useLayoutEffect(() => {
    const kinds = Array.from(document.querySelectorAll('[data-slide-kind]'), (node) => ({
      id: node.dataset.slideId, kind: node.dataset.slideKind,
    }));
    console.log(`contentkit-probe ${JSON.stringify({ frame, slides: kinds })}`);
  });
  return null;
}

function Slides(props) {
  const { renderer, scenes, timing, cues, assets, style, flow, slideStyle, metadata, hero, captions, browserIntro, outro, probe } = props;
  const plan = { scenes, metadata, flow, hero, captions, browserIntro };
  const slideProps = planToSlideProps(plan, renderer, style, { timing, cues, assets, outro, slideStyle });
  const imageDims = useImageDims(slideProps.config.slides);
  const { width } = useVideoConfig();
  // The legacy slides are laid out for 1080x1920; other sizes scale the whole frame.
  return <AbsoluteFill style={{ overflow: 'hidden' }}>
    <div style={{ position: 'absolute', left: 0, top: 0, width: LEGACY_OUTPUT.w, height: LEGACY_OUTPUT.h, transformOrigin: '0 0', transform: `scale(${width / LEGACY_OUTPUT.w})` }}>
      <SlideVideo {...slideProps} imageDims={imageDims}
        renderKitSlide={(slide) => (slide.type === 'flow' ? <FlowSlide flow={slide.data} step={slide.data.step} theme={slide.theme} /> : undefined)} />
    </div>
    {probe ? <SlideProbe /> : null}
  </AbsoluteFill>;
}

function Root() {
  return <Composition id="editorial-slides" component={Slides} width={1080} height={1920} fps={30}
    durationInFrames={1} defaultProps={{}}
    calculateMetadata={({ props }) => ({ width: props.renderer.width, height: props.renderer.height,
      fps: props.renderer.fps, durationInFrames: props.timing.totalFrames + (props.outro?.frames ?? 0) })} />;
}

registerRoot(Root);
