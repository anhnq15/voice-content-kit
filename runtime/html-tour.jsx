import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  AbsoluteFill, Composition, IFrame, Img, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import { repoCaption } from './repo-caption.mjs';
import { tourCameraAtFrame, tourHighlightAtShot, tourShutterAtFrame, tourWindows } from './tour-camera.mjs';
import { presenterArrow } from './tour-presenter.mjs';
import { LEGACY_OUTPUT, LegacyTour } from './legacy-tour.jsx';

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

/**
 * Chibi in the shared presenter zone, drawn in 1080x1920 units and scaled to
 * the output. `highlight` is the on-screen box (output pixels) it points at.
 */
export function TourPresenter({ cue, highlight, zone, renderer, assets, style, shutter, unit }) {
  if (!cue) return null;
  const pointing = cue.pose === 'point-right' && Boolean(highlight);
  const { chibi } = zone;
  const target = highlight && { x: highlight.left / unit, y: highlight.top / unit, width: highlight.width / unit, height: highlight.height / unit };
  const arrow = pointing && presenterArrow(target, zone);
  const stroke = 4;
  return <AbsoluteFill aria-hidden style={{ pointerEvents: 'none' }}>
    <div style={{ position: 'absolute', left: 0, top: 0, width: 1080, height: 1920, transformOrigin: '0 0', transform: `scale(${unit})` }}>
      {[renderer.chibi.neutralAssetId, renderer.chibi.pointRightAssetId].map((id, index) => (
        <Img key={id} alt="" src={staticFile(assets[id])}
          style={{ position: 'absolute', left: chibi.x, top: chibi.y, width: chibi.width, height: chibi.height, objectFit: 'contain',
            objectPosition: 'center bottom', opacity: index === Number(pointing) ? 1 : 0, filter: `drop-shadow(0 0 8px ${style.accent})` }} />
      ))}
      {target && <div style={{ position: 'absolute', left: target.x, top: target.y, width: target.width, height: target.height,
        boxSizing: 'border-box', border: `${stroke}px solid ${style.accent}`, borderRadius: 12, opacity: 1 - shutter }} />}
      {pointing && <>
        <div style={{ position: 'absolute', left: arrow.start.x, top: arrow.start.y, width: arrow.length, height: stroke,
          background: style.accent, transform: `rotate(${arrow.angle}rad)`, transformOrigin: '0 50%', opacity: 1 - shutter }} />
      </>}
    </div>
  </AbsoluteFill>;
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

function StaticTour({ scenes, camera, timing, cues, renderer, assets, style, presenterZone }) {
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
  const caption = renderer.repoCard && repoCaption(cue, sample);
  const unit = Math.min(width, height);
  const box = shot.scene.chibi?.highlight;
  const highlight = box && 'x' in box ? tourHighlightAtShot(shot, box, output) : null;
  return <AbsoluteFill style={{ background: 'black', overflow: 'hidden', pointerEvents: 'none' }}>
    <Snapshot key={`${page}:${viewport.width}:${viewport.height}`} {...shot} />
    <TourMarks shot={shot} area={output} frame={frame} accent={style.accent} />
    {shutter > 0 && <AbsoluteFill style={{ background: 'black', opacity: shutter }} />}
    {presenting && <TourPresenter cue={shot.scene.chibi} highlight={highlight} zone={presenterZone} renderer={renderer}
      assets={assets} style={style} shutter={shutter} unit={width / 1080} />}
    {cue && <div style={{ position: 'absolute', bottom: '6%', left: '8%', right: '8%', textAlign: 'center',
      color: 'white', fontFamily: 'Be Vietnam Pro', fontSize: unit * 0.037, fontWeight: 700,
      lineHeight: 1.3, maxHeight: '23%', overflow: 'hidden' }}>
      <span style={{ background: '#101419', padding: '0.18em 0.45em', boxDecorationBreak: 'clone', overflowWrap: 'anywhere' }}>
        {caption ? caption.words.join(' ') : cue.text}
      </span>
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
