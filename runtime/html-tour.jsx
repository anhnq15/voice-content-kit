import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  AbsoluteFill, Composition, IFrame, Img, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import { repoCaption } from './repo-caption.mjs';
import { tourCameraAtFrame, tourHighlightAtShot, tourPresenterArea, tourShutterAtFrame, tourWindows } from './tour-camera.mjs';

function applyFocus(doc, focusId) {
  const targets = [...doc.querySelectorAll('[data-contentkit-focus]')];
  const selected = targets.find((target) => target.dataset.contentkitFocus === focusId);
  for (const target of targets) {
    target.toggleAttribute('data-contentkit-hidden',
      Boolean(selected && !selected.contains(target) && !target.contains(selected)));
  }
}

function Snapshot({ scene, scale, x, y }) {
  const ref = useRef(null);
  const loaded = useRef(false);
  const { cancelRender, continueRender, delayRender } = useDelayRender();
  useLayoutEffect(() => {
    if (loaded.current) applyFocus(ref.current.contentDocument, scene.focusId);
  }, [scene.focusId]);
  return <IFrame ref={ref} title="Tour snapshot" sandbox="allow-same-origin"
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
      applyFocus(doc, scene.focusId);
      const handle = delayRender(`Load snapshot fonts for ${scene.page}`);
      doc.fonts.ready.then((fonts) => {
        if ([...fonts].some((font) => font.status === 'error')) {
          cancelRender(new Error(`Tour page contains an unreadable font: ${scene.page}`));
        } else {
          continueRender(handle);
        }
      }, cancelRender);
    }}
    style={{ width: scene.viewport.width, height: scene.viewport.height,
      display: 'block', border: 0, transformOrigin: '0 0', transform: `translate(${x}px,${y}px) scale(${scale})` }} />;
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

function HtmlTour({ scenes, camera, timing, cues, renderer, assets, style }) {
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
      fps: props.renderer.fps, durationInFrames: props.timing.totalFrames })} />;
}

registerRoot(Root);
