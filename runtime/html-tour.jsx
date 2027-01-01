import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  AbsoluteFill, Composition, IFrame, registerRoot, Sequence, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import { karaokeCaption } from './repo-caption.mjs';
import { tourCameraAtFrame, tourHighlightAtShot, tourShutterAtFrame, tourWindows } from './tour-camera.mjs';
import { TourPresenter } from './presenter.jsx';
import { AvatarOverlay } from './legacy/slide/AvatarOverlay';
import { Watermark } from './legacy/shared/Watermark';
import { LEGACY_OUTPUT, LegacyTour } from './legacy-tour.jsx';

export { TourPresenter };

function applyFocus(doc, scene) {
  const targets = [...doc.querySelectorAll('[data-contentkit-focus]')];
  const selected = targets.find((target) => target.dataset.contentkitFocus === scene.focusId);
  for (const target of targets) {
    target.toggleAttribute('data-contentkit-hidden',
      Boolean(selected && !selected.contains(target) && !target.contains(selected)));
  }
  // Only the active tile of a generated page is painted (legacy data-tour-active).
  if (scene.tileId) {
    for (const tile of doc.querySelectorAll('[data-tour-tile]')) {
      tile.toggleAttribute('data-contentkit-hidden', tile.id !== scene.tileId);
    }
  }
  for (const node of doc.querySelectorAll('[data-contentkit-line], [data-contentkit-emphasis]')) {
    node.removeAttribute('data-contentkit-line');
    node.removeAttribute('data-contentkit-emphasis');
  }
  if (!selected) return;
  if (scene.emphasis) {
    const emphasis = selected.querySelector(scene.emphasis === 'stars' ? '.ds-stat' : '.fx-focus-target') ?? selected;
    emphasis.setAttribute('data-contentkit-emphasis', '');
  }
  if (!scene.lineFocus) return;
  let lines = [...selected.querySelectorAll('[data-line]')];
  if (!lines.length) {
    const pre = selected.matches('pre') ? selected : selected.querySelector('pre');
    if (!pre) return;
    lines = pre.textContent.split('\n').map((text, index) => {
      const line = doc.createElement('span');
      line.dataset.line = String(index + 1);
      line.textContent = text;
      return line;
    });
    pre.replaceChildren(...lines.flatMap((line, index) => index === 0 ? [line] : ['\n', line]));
  }
  for (const line of lines) {
    line.toggleAttribute('data-contentkit-line', scene.lineFocus.includes(Number(line.dataset.line)));
  }
}

function Snapshot({ scene, scale, x, y }) {
  const ref = useRef(null);
  const loaded = useRef(false);
  const { cancelRender, continueRender, delayRender } = useDelayRender();
  useLayoutEffect(() => {
    if (loaded.current) applyFocus(ref.current.contentDocument, scene);
  }, [scene]);
  // The camera moves a wrapper, as the legacy CameraStage did: Chromium paints
  // the part of a tall iframe the wrapper brings into view.
  return <div style={{ width: scene.viewport.width, height: scene.viewport.height, transformOrigin: '0 0',
    transform: `translate3d(${x}px,${y}px,0) scale(${scale})`, willChange: 'transform' }}>
    <IFrame ref={ref} title="Tour snapshot" sandbox="allow-same-origin"
    src={staticFile(`kit-tour/${scene.page}.html`)}
    onError={() => cancelRender(new Error(`Could not load Tour page ${scene.page}`))}
    onLoad={(event) => {
      const doc = event.currentTarget.contentDocument;
      if (!doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
        cancelRender(new Error(`Tour page failed to load: ${scene.page}`));
        return;
      }
      if ([...doc.images].some((img) => img.naturalWidth === 0)) {
        cancelRender(new Error(`Tour page contains an unreadable image: ${scene.page}`));
        return;
      }
      loaded.current = true;
      applyFocus(doc, scene);
      const handle = delayRender(`Load snapshot fonts for ${scene.page}`);
      doc.fonts.ready.then((fonts) => {
        if ([...fonts].some((font) => font.status === 'error')) {
          cancelRender(new Error(`Tour page contains an unreadable font: ${scene.page}`));
        } else {
          continueRender(handle);
        }
      }, cancelRender);
    }}
    style={{ width: scene.viewport.width, height: scene.viewport.height, display: 'block', border: 0 }} />
  </div>;
}

function TourMarks({ shot, area, frame, accent }) {
  const { scene, x, y, scale } = shot;
  if (!scene.cursor && !scene.annotation) return null;
  const progress = Math.max(0, Math.min(1, (frame - scene.startFrame) / Math.max(1, scene.endFrame - scene.startFrame - 1)));
  const moving = Math.min(1, progress / 0.7);
  const eased = moving * moving * (3 - 2 * moving);
  const box = tourHighlightAtShot(shot, scene.focus, { ...area, left: 0, top: 0 });
  const cursor = scene.cursor;
  const left = cursor ? x + (cursor.from.x + (cursor.to.x - cursor.from.x) * eased) * scale : 0;
  const top = cursor ? y + (cursor.from.y + (cursor.to.y - cursor.from.y) * eased) * scale : 0;
  const size = Math.min(area.width, area.height) * 0.047;
  const ink = Math.min(1, progress * 3);
  return <AbsoluteFill aria-hidden style={{ pointerEvents: 'none' }}>
    {scene.annotation && box && <svg style={{ position: 'absolute', inset: 0, overflow: 'visible' }}
      width={area.width} height={area.height} fill="none" stroke={accent} strokeWidth={size * 0.105} strokeLinecap="round">
      {scene.annotation === 'circle'
        ? <ellipse cx={box.left + box.width / 2} cy={box.top + box.height / 2}
          rx={box.width * 0.49} ry={box.height * 0.48} pathLength="1" strokeDasharray="1" strokeDashoffset={1 - ink} />
        : <path d={`M${box.left + box.width * 0.89},${box.top + box.height * 0.84}
          L${box.left + box.width * 0.63},${box.top + box.height * 0.59}
          m${size * 0.12},${size * 0.83} l${-size * 0.12},${-size * 0.83} l${size * 0.83},${size * 0.12}`}
          pathLength="1" strokeDasharray="1" strokeDashoffset={1 - ink} />}
    </svg>}
    {cursor && <svg viewBox="0 0 28 28" width={size} height={size} style={{ position: 'absolute', left, top }}>
      {cursor.kind !== 'hover' && progress >= 0.7 && <circle cx="4" cy="4" r={4 + 48 * (progress - 0.7)}
        fill="none" stroke={accent} opacity={1 - (progress - 0.7) / 0.3} />}
      <path d="M4 3L22 17L13 18L10 26Z" fill="white" stroke="#101419" strokeWidth="1.6" />
    </svg>}
  </AbsoluteFill>;
}

function HtmlTour(props) {
  const { width } = useVideoConfig();
  if (!props.generatedTour) return <StaticTour {...props} />;
  // Generated tile pages use the legacy presentation layer, laid out for 1080x1920.
  return <AbsoluteFill style={{ background: '#000', overflow: 'hidden' }}>
    <div style={{ width: LEGACY_OUTPUT.w, height: LEGACY_OUTPUT.h, transformOrigin: '0 0', transform: `scale(${width / LEGACY_OUTPUT.w})` }}>
      <LegacyTour {...props} />
    </div>
  </AbsoluteFill>;
}

/** Logo and label of a branded run, laid out for a 1080 px wide frame as in the generated Tours. */
function TourBranding({ branding, windows, width, height }) {
  const scale = width / LEGACY_OUTPUT.w;
  const layer = { position: 'absolute', left: 0, top: 0, width: LEGACY_OUTPUT.w, height: height / scale,
    transformOrigin: '0 0', transform: `scale(${scale})` };
  // A transformed layer blends its content only with itself, so the layer of the label repeats the blend mode of
  // Watermark to reach the page. The logo has its own layer and keeps its colors.
  return <>
    <div style={{ ...layer, mixBlendMode: 'difference' }}>{branding.label ? windows.map(({ id, startFrame, endFrame }, index) => (
      <Sequence key={id} from={index && startFrame} durationInFrames={endFrame - (index && startFrame)}><Watermark seed={id} text={branding.label} /></Sequence>
    )) : null}</div>
    <div style={layer}>{branding.avatar ? <AvatarOverlay src={branding.avatar} position={branding.logo} /> : null}</div>
  </>;
}

function StaticTour({ scenes, camera, timing, cues, renderer, assets, style, presenterZone, branding }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const windows = useMemo(() => tourWindows(scenes, timing), [scenes, timing]);
  const presenting = renderer.chibi && scenes.some(({ chibi }) => chibi);
  const output = { left: 0, top: 0, width, height };
  const shot = tourCameraAtFrame(frame, windows, camera, { width, height });
  const { page, viewport } = shot.scene;
  const shutter = tourShutterAtFrame(frame, windows, camera.transitionMs, fps);
  const sample = frame * timing.sampleRate / fps;
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const karaoke = karaokeCaption(cues, cue, sample, { maxWords: 8, maxChars: 42 });
  const unit = Math.min(width, height);
  const captionFontSize = Math.round(unit * 0.036 * (karaoke?.fontScale ?? 1) * 10) / 10;
  const box = shot.scene.chibi?.highlight;
  const highlight = box && 'x' in box ? tourHighlightAtShot(shot, box, output) : null;
  return <AbsoluteFill style={{ background: 'black', overflow: 'hidden', pointerEvents: 'none' }}>
    <Snapshot key={`${page}:${viewport.width}:${viewport.height}`} {...shot} />
    <TourMarks shot={shot} area={output} frame={frame} accent={style.accent} />
    {shutter > 0 && <AbsoluteFill style={{ background: 'black', opacity: shutter }} />}
    {presenting && <TourPresenter cue={shot.scene.chibi} highlight={highlight} zone={presenterZone} renderer={renderer}
      assets={assets} style={style} shutter={shutter} unit={width / 1080} />}
    {branding && <TourBranding branding={branding} windows={windows} width={width} height={height} />}
    {karaoke && <div style={{ position: 'absolute', bottom: '18.5%', left: '50%', transform: 'translateX(-50%)',
      width: 'fit-content', maxWidth: 'min(82%, calc(100% - 140px))', boxSizing: 'border-box',
      padding: `${Math.round(unit * 0.013)}px ${Math.round(unit * 0.024)}px`,
      borderRadius: Math.round(unit * 0.02), border: '1px solid rgba(255,255,255,0.14)',
      background: 'rgba(12,16,24,0.78)', boxShadow: '0 8px 24px rgba(0,0,0,0.34)',
      display: 'flex', flexWrap: 'wrap', justifyContent: 'center', alignItems: 'center',
      gap: `${Math.round(unit * 0.004)}px ${Math.round(unit * 0.01)}px`,
      fontFamily: 'Be Vietnam Pro', fontSize: captionFontSize, fontWeight: 800,
      lineHeight: 1.28, maxHeight: Math.ceil(captionFontSize * 1.28 * 2 + unit * 0.03), overflow: 'hidden' }}>
      {karaoke.words.map((word, index) => {
        const isActive = index === karaoke.active;
        const isSpoken = index < karaoke.active;
        const pct = isActive ? Math.round((karaoke.progress ?? 1) * 100) : 0;
        return <span key={`${word}-${index}`} style={{
          position: 'relative', display: 'inline-block',
          color: isActive ? 'rgba(255,255,255,0.58)' : isSpoken ? '#ffffff' : 'rgba(255,255,255,0.62)',
          transform: isActive ? 'scale(1.04)' : 'none', overflowWrap: 'anywhere',
        }}>
          <span>{word}</span>
          {isActive ? <span aria-hidden style={{
            position: 'absolute', inset: 0,
            backgroundImage: `linear-gradient(90deg, #ffd54f 0%, #ffd54f ${pct}%, transparent ${pct + 0.01}%, transparent 100%)`,
            WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent', pointerEvents: 'none',
          }}>{word}</span> : null}
        </span>;
      })}
    </div>}
  </AbsoluteFill>;
}

function Root() {
  return <Composition id="html-tour" component={HtmlTour} width={720} height={1280} fps={24}
    durationInFrames={1} defaultProps={{}}
    calculateMetadata={({ props }) => ({ width: props.renderer.width, height: props.renderer.height,
      fps: props.renderer.fps, durationInFrames: props.timing.totalFrames + (props.outro?.frames ?? 0) })} />;
}

registerRoot(Root);
