import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  AbsoluteFill, Composition, IFrame, Img, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import { repoCaption } from './repo-caption.mjs';
import { tourCameraAtFrame, tourHighlightAtShot, tourPresenterArea, tourShutterAtFrame, tourWindows } from './tour-camera.mjs';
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

function TourPresenter({ shot, area, renderer, assets, style, shutter }) {
  const cue = shot.scene.chibi;
  if (!cue) return null;
  const pointing = cue.pose === 'point-right';
  const target = cue.highlight ?? (pointing ? shot.scene.focus : null);
  const highlight = target && tourHighlightAtShot(shot, target, area);
  const height = Math.min(area.left * 0.92 * 1.5, renderer.height * 0.29);
  const width = height / 1.5;
  const left = (area.left - width) / 2;
  const top = renderer.height * 0.45;
  const stroke = renderer.width * 0.004;
  const fingerX = left + width * 0.88;
  const fingerY = top + height * 0.15;
  const dx = highlight ? highlight.left - fingerX : 0;
  const dy = highlight ? highlight.top + highlight.height / 2 - fingerY : 0;
  return (
    <>
      {[renderer.chibi.neutralAssetId, renderer.chibi.pointRightAssetId].map((id, index) => (
        <Img key={id} alt="" src={staticFile(assets[id])}
          style={{ position: 'absolute', width, height, left, top, objectFit: 'contain',
            opacity: index === Number(pointing) ? 1 : 0,
            filter: `drop-shadow(0 0 ${stroke * 2}px ${style.accent})` }} />
      ))}
      {highlight && (
        <div aria-hidden style={{ position: 'absolute', ...highlight, boxSizing: 'border-box',
          border: `${stroke}px solid ${style.accent}`, borderRadius: stroke * 3,
          boxShadow: `0 0 ${stroke}px ${style.background}`, opacity: 1 - shutter }} />
      )}
      {pointing && highlight && (
        <div aria-hidden style={{ position: 'absolute', left: fingerX, top: fingerY,
          width: Math.hypot(dx, dy), height: stroke * 0.55, background: style.accent,
          transform: `rotate(${Math.atan2(dy, dx)}rad)`, transformOrigin: '0 50%', opacity: 1 - shutter }} />
      )}
    </>
  );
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

function StaticTour({ scenes, camera, timing, cues, renderer, assets, style }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const windows = useMemo(() => tourWindows(scenes, timing), [scenes, timing]);
  const area = renderer.chibi && scenes.some(({ chibi }) => chibi) ? tourPresenterArea({ width, height }) : null;
  const shot = tourCameraAtFrame(frame, windows, camera, area ? { ...area, contain: true } : { width, height });
  const { page, viewport } = shot.scene;
  const shutter = tourShutterAtFrame(frame, windows, camera.transitionMs, fps);
  const sample = frame * timing.sampleRate / fps;
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const caption = renderer.repoCard && repoCaption(cue, sample);
  const unit = Math.min(width, height);
  const snapshot = <>
    <Snapshot key={`${page}:${viewport.width}:${viewport.height}`} {...shot} />
    <TourMarks shot={shot} area={area ?? { width, height }} frame={frame} accent={style.accent} />
    {shutter > 0 && <AbsoluteFill style={{ background: 'black', opacity: shutter }} />}
  </>;
  return <AbsoluteFill style={{ background: area ? style.background : 'black', overflow: 'hidden', pointerEvents: 'none' }}>
    {area ? <>
      <div style={{ position: 'absolute', ...area, overflow: 'hidden', borderRadius: unit * 0.015 }}>
        {snapshot}
      </div>
      <TourPresenter shot={shot} area={area} renderer={renderer} assets={assets} style={style} shutter={shutter} />
    </> : snapshot}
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
