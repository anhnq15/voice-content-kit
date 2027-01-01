// Slides drawn by the legacy SlideVideo, ported from
// create-video-from-md/my-ai-news-video at 87f26b2 into runtime/legacy/slide
// (see runtime/legacy/NOTICE.md). This file adapts kit render props through
// planToSlideProps and adds the kit-only flow slide and the presenter (Chibi).
import React, { useEffect, useLayoutEffect, useState } from 'react';
import { AbsoluteFill, Composition, continueRender, delayRender, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import { SlideVideo } from './legacy/slide/index';
import { VisualStyleProvider } from './legacy/slide/visual-style';
import { planToSlideProps } from './legacy/slide/adapter.mjs';
import { FlowSlide } from './slide-flow.jsx';
import { LEGACY_OUTPUT } from './legacy-timeline.mjs';
import { TourPresenter } from './presenter.jsx';
import { presenterArrow } from './tour-presenter.mjs';

// Below this size (frame pixels) a target counts as hidden, as in runtime/layout-audit.mjs.
const MIN_TARGET = 8;

// The legacy TikTok caption preset clears the bottom 360px of a 1080x1920 frame.
const CAPTION_BOTTOM = 360;
const CHIBI_HEIGHT = 216;
const SLIDE_CHIBI = { x: 64, y: LEGACY_OUTPUT.h - CAPTION_BOTTOM - CHIBI_HEIGHT, width: 144, height: CHIBI_HEIGHT };
const CAPTION_BOX = { left: 160, width: 760, bottom: CAPTION_BOTTOM };
const CHIBI_CAPTION_BOX = { ...CAPTION_BOX, left: 232, width: 688 };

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

const isClear = (color) => /^rgba\(.*, 0\)$/u.test(color) || color === 'transparent';
const gradientColors = (image) => (image.match(/rgba?\([^)]*\)/gu) ?? []).filter((color) => !isClear(color));

/** Left and right edge of the glyph lines of a text, and of the box it is drawn in: the nearest filled or bordered parent. */
function measureLine(node, slide) {
  const range = document.createRange();
  range.selectNodeContents(node);
  const edges = ({ left, right }) => [left, right];
  for (let at = node; at !== slide; at = at.parentElement) {
    const { backgroundColor, backgroundImage, borderTopWidth, borderTopStyle, webkitBackgroundClip } = getComputedStyle(at);
    const filled = webkitBackgroundClip !== 'text' && (!isClear(backgroundColor) || backgroundImage !== 'none');
    if (filled || (borderTopStyle !== 'none' && borderTopWidth !== '0px')) return { line: edges(range.getBoundingClientRect()), box: edges(at.getBoundingClientRect()) };
  }
  return { line: edges(range.getBoundingClientRect()), box: null };
}

/** Texts of the slides with their colors and every color that can lie behind them, and the shape of each card. */
function measureStyle() {
  const texts = [];
  const cards = [];
  for (const node of document.querySelectorAll('[data-slide-id] *')) {
    const css = getComputedStyle(node);
    const slideId = node.closest('[data-slide-id]').dataset.slideId;
    const bounds = node.getBoundingClientRect().toJSON();
    if (css.boxShadow !== 'none') cards.push({ slideId, bounds, radius: css.borderTopLeftRadius, shadow: css.boxShadow });
    const text = Array.from(node.childNodes, (child) => (child.nodeType === Node.TEXT_NODE ? child.data : '')).join('').trim();
    if (!text || !node.checkVisibility({ checkOpacity: true })) continue;
    const clipped = css.webkitBackgroundClip === 'text';
    const layers = [];
    for (let at = clipped ? node.parentElement : node; at; at = at.parentElement) {
      const { backgroundColor, backgroundImage } = getComputedStyle(at);
      const gradient = gradientColors(backgroundImage);
      if (gradient.length) layers.push(gradient);
      if (!isClear(backgroundColor)) layers.push([backgroundColor]);
    }
    texts.push({ slideId, text, bounds, ...measureLine(node, node.closest('[data-slide-id]')), font: css.fontFamily,
      colors: clipped ? gradientColors(css.backgroundImage) : [node instanceof SVGElement ? css.fill : css.color], layers });
  }
  return { texts, cards };
}

/** State of the parts that follow the narration, whatever the style: [slideId, name, text, attributes of its shapes]. */
function measureMotion() {
  const shape = (node) => ['transform', 'd'].map((name) => node.getAttribute(name));
  return Array.from(document.querySelectorAll('[data-motion]'), (node) => [node.closest('[data-slide-id]').dataset.slideId, node.dataset.motion,
    node.textContent, [node, ...node.querySelectorAll('*')].map(shape).filter((values) => values.some(Boolean))]);
}

/** Render probe for the visible slide, its caption layout, the drawn style and the parts that follow the narration. */
function SlideProbe() {
  const frame = useCurrentFrame();
  useLayoutEffect(() => {
    const kinds = Array.from(document.querySelectorAll('[data-slide-kind]'), (node) => ({
      id: node.dataset.slideId, kind: node.dataset.slideKind,
    }));
    const captions = Array.from(document.querySelectorAll('[data-narration-caption]'), (node) => ({
      bounds: node.getBoundingClientRect().toJSON(),
      words: Array.from(node.children, (word) => ({
        text: word.firstElementChild.textContent,
        bounds: word.firstElementChild.getBoundingClientRect().toJSON(),
        lines: word.firstElementChild.getClientRects().length,
      })),
    }));
    console.log(`contentkit-probe ${JSON.stringify({ frame, slides: kinds, captions, style: measureStyle(), motion: measureMotion() })}`);
  });
  return null;
}

/**
 * The presenter cue of a scene. A flow scene without one keeps the former
 * board behaviour: Chibi points at the active card on step 2.
 */
function presenterCue(scene) {
  if (scene.chibi) return scene.chibi;
  if (scene.layout.kind === 'flow' && scene.layout.step === 2) return { pose: 'point-right', highlight: { targetId: 'step-2' } };
  return { pose: 'neutral' };
}

/**
 * Box of [data-slide-el=targetId] inside slide `slideId`, in 1080x1920 frame
 * pixels, measured from the rendered DOM. null when the element is missing,
 * hidden, too small or outside the frame.
 */
function measureTarget(slideId, targetId) {
  const frameNode = document.querySelector('[data-slide-frame]');
  const node = document.querySelector(`[data-slide-id="${slideId}"] [data-slide-el="${targetId}"]`);
  if (!frameNode || !node) return null;
  const frame = frameNode.getBoundingClientRect();
  const scale = frame.width / LEGACY_OUTPUT.w;
  const rect = node.getBoundingClientRect();
  const box = { x: (rect.left - frame.left) / scale, y: (rect.top - frame.top) / scale, width: rect.width / scale, height: rect.height / scale };
  // Not yet popped in (opacity 0 on it or an ancestor) counts as hidden, as in the Frame clock's measure().
  const visible = typeof node.checkVisibility === 'function'
    ? node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })
    : getComputedStyle(node).visibility !== 'hidden';
  const inside = box.x >= -0.5 && box.y >= -0.5 && box.x + box.width <= LEGACY_OUTPUT.w + 0.5 && box.y + box.height <= LEGACY_OUTPUT.h + 0.5;
  if (!visible || box.width < MIN_TARGET || box.height < MIN_TARGET || !inside) return null;
  return Object.fromEntries(Object.entries(box).map(([key, value]) => [key, Math.round(value * 100) / 100]));
}

/**
 * Chibi of one slide, in the portrait safe area for the slide's own window. The
 * arrow ends in the box measured for chibi.highlight.targetId on this frame.
 */
function SlidePresenter({ cue, slideId, durationInFrames, zone, renderer, assets, style, probe }) {
  const frame = useCurrentFrame();
  const [box, setBox] = useState(null);
  const targetId = cue.pose === 'point-right' && cue.highlight?.targetId !== 'repo' ? cue.highlight?.targetId : undefined;
  useLayoutEffect(() => {
    const next = targetId ? measureTarget(slideId, targetId) : null;
    setBox((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    if (probe && frame < durationInFrames) {
      const arrow = next && presenterArrow(next, zone);
      console.log(`contentkit-probe ${JSON.stringify({ frame: frame + (probe.from ?? 0), presenter: { slideId, targetId: targetId ?? null, box: next, arrow: arrow || null } })}`);
    }
  });
  if (frame >= durationInFrames) return null;
  return <TourPresenter cue={cue} zone={zone} renderer={renderer} assets={assets} style={style} shutter={0} unit={1}
    highlight={box && { left: box.x, top: box.y, width: box.width, height: box.height }} />;
}

function Slides(props) {
  const { renderer, scenes, timing, cues, assets, style, flow, slideStyle, metadata, hero, captions, browserIntro, outro, probe, presenterZone, branding, styleTokens, styleFonts } = props;
  const plan = { scenes, metadata, flow, hero, captions, browserIntro };
  const slideProps = planToSlideProps(plan, renderer, style, { timing, cues, assets, outro, slideStyle, branding });
  const imageDims = useImageDims(slideProps.config.slides);
  const { width, height } = useVideoConfig();
  const scale = Math.min(width / LEGACY_OUTPUT.w, height / LEGACY_OUTPUT.h);
  const zone = renderer.chibi && presenterZone && { ...presenterZone, chibi: SLIDE_CHIBI };
  // A style with a presenter color uses it for the halo, the arrow and the box of Chibi.
  const presenterStyle = { ...style, accent: styleTokens?.overrides.presenter ?? style?.accent };
  const renderPresenter = zone ? (slide, index, window) => (
    <SlidePresenter cue={presenterCue(scenes[index])} slideId={slide.id} durationInFrames={window.durationInFrames} zone={zone}
      renderer={renderer} assets={assets} style={presenterStyle} probe={probe && { from: window.fromFrame }} />
  ) : undefined;
  // The legacy slides are laid out for 1080x1920; other sizes scale the whole frame.
  return <VisualStyleProvider tokens={styleTokens} faces={styleFonts}>
  <AbsoluteFill style={{ overflow: 'hidden' }}>
    <div data-slide-frame style={{ position: 'absolute', left: (width - LEGACY_OUTPUT.w * scale) / 2, top: (height - LEGACY_OUTPUT.h * scale) / 2,
      width: LEGACY_OUTPUT.w, height: LEGACY_OUTPUT.h, transformOrigin: '0 0', transform: `scale(${scale})` }}>
      <SlideVideo {...slideProps} imageDims={imageDims} renderPresenter={renderPresenter}
        captionBox={zone ? CHIBI_CAPTION_BOX : CAPTION_BOX}
        renderKitSlide={(slide) => (slide.type === 'flow' ? <FlowSlide flow={slide.data} step={slide.data.step} /> : undefined)} />
    </div>
    {probe ? <SlideProbe /> : null}
  </AbsoluteFill>
  </VisualStyleProvider>;
}

function Root() {
  return <Composition id="editorial-slides" component={Slides} width={1080} height={1920} fps={30}
    durationInFrames={1} defaultProps={{}}
    calculateMetadata={({ props }) => ({ width: props.renderer.width, height: props.renderer.height,
      fps: props.renderer.fps, durationInFrames: props.timing.totalFrames + (props.outro?.frames ?? 0) })} />;
}

registerRoot(Root);
