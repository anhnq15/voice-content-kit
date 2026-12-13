import React, { useLayoutEffect, useMemo, useRef } from 'react';
import {
  AbsoluteFill, Composition, IFrame, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import { tourCameraAtFrame, tourShutterAtFrame, tourWindows } from './tour-camera.mjs';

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

function HtmlTour({ scenes, camera, timing, cues }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const windows = useMemo(() => tourWindows(scenes, timing), [scenes, timing]);
  const shot = tourCameraAtFrame(frame, windows, camera, { width, height });
  const { page, viewport } = shot.scene;
  const shutter = tourShutterAtFrame(frame, windows, camera.transitionMs, fps);
  const sample = frame * timing.sampleRate / fps;
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const unit = Math.min(width, height);
  return <AbsoluteFill style={{ background: 'black', overflow: 'hidden', pointerEvents: 'none' }}>
    <Snapshot key={`${page}:${viewport.width}:${viewport.height}`} {...shot} />
    {shutter > 0 && <AbsoluteFill style={{ background: 'black', opacity: shutter }} />}
    {cue && <div style={{ position: 'absolute', bottom: '6%', left: '8%', right: '8%', textAlign: 'center',
      color: 'white', fontFamily: 'Be Vietnam Pro', fontSize: unit * 0.037, fontWeight: 700,
      lineHeight: 1.3, maxHeight: '23%', overflow: 'hidden' }}>
      <span style={{ background: '#101419', padding: '0.18em 0.45em', boxDecorationBreak: 'clone', overflowWrap: 'anywhere' }}>
        {cue.text}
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
