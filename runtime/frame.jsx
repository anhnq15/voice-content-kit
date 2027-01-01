import React, { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  AbsoluteFill, Composition, IFrame, Img, registerRoot, Sequence, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import { flushSync } from 'react-dom';
import { BrowserIntro } from './legacy/shared/BrowserIntro';
import { TourPresenter } from './presenter.jsx';
import { presenterArrow } from './tour-presenter.mjs';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/be-vietnam-pro/800.css';
import { karaokeCaption } from './repo-caption.mjs';
import {
  brandingPosition,
  captionPlacement,
  captionStyleFor,
  chibiLayoutGeometry,
  frameAt,
  frameChibiStateAt,
  frameTransitionAt,
  frameWindows,
  libraryClock,
  libraryTimeAt,
} from './frame-timeline.mjs';

function applyChibiDom(doc, highlightTargetId, style) {
  if (!doc) return;
  if (style?.accent) doc.documentElement.style.setProperty('--kit-accent', style.accent);
  if (style?.background) doc.documentElement.style.setProperty('--kit-background', style.background);
  for (const el of doc.querySelectorAll('[data-contentkit-highlighted]')) {
    el.removeAttribute('data-contentkit-highlighted');
  }
  if (highlightTargetId) {
    const target = doc.getElementById(highlightTargetId);
    if (target) target.setAttribute('data-contentkit-highlighted', 'true');
  }
}

function measureElementBoxes(doc) {
  const boxes = {};
  if (!doc) return boxes;
  for (const el of doc.querySelectorAll('[id]')) {
    const id = el.getAttribute('id');
    if (!id) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      boxes[id] = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
    }
  }
  return boxes;
}

function FramePage({ page, designWidth, designHeight, scale, highlightTargetId, style, onMeasuredBoxes }) {
  const ref = useRef(null);
  const loaded = useRef(false);
  const { cancelRender, continueRender, delayRender } = useDelayRender();
  useLayoutEffect(() => {
    if (loaded.current && ref.current?.contentDocument) {
      applyChibiDom(ref.current.contentDocument, highlightTargetId, style);
    }
  }, [highlightTargetId, style?.accent, style?.background]);
  return (
    <IFrame
      ref={ref}
      title={`Frame ${page}`}
      sandbox="allow-same-origin"
      src={staticFile(`kit-frame/${page}.html`)}
      onError={() => cancelRender(new Error(`Could not load Frame page ${page}`))}
      onLoad={(event) => {
        const doc = event.currentTarget.contentDocument;
        if (!doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')) {
          cancelRender(new Error(`Frame page failed offline CSP verification: ${page}`));
          return;
        }
        if ([...doc.images].some((img) => img.naturalWidth === 0)) {
          cancelRender(new Error(`Frame page contains an unreadable image: ${page}`));
          return;
        }
        loaded.current = true;
        applyChibiDom(doc, highlightTargetId, style);
        const handle = delayRender(`Load Frame snapshot fonts for ${page}`);
        doc.fonts.ready.then((fonts) => {
          if ([...fonts].some((font) => font.status === 'error')) {
            cancelRender(new Error(`Frame page contains an unreadable font: ${page}`));
          } else if (onMeasuredBoxes) {
            onMeasuredBoxes(page, measureElementBoxes(doc));
            requestAnimationFrame(() => continueRender(handle));
          } else {
            continueRender(handle);
          }
        }, cancelRender);
      }}
      style={{
        // Out of the AbsoluteFill flex column: as a flex item the 1920px-tall iframe shrank to the
        // video height (640px at 360x640) before the scale, so only the top third of the page showed.
        position: 'absolute',
        left: 0,
        top: 0,
        width: designWidth,
        height: designHeight,
        display: 'block',
        border: 0,
        transformOrigin: '0 0',
        transform: `scale(${scale})`,
      }}
    />
  );
}

function LibraryPage({ page, seconds, designWidth, designHeight, scale, onBoxes }) {
  const ref = useRef(null);
  const loaded = useRef(false);
  const identity = useId();
  const { cancelRender, continueRender, delayRender } = useDelayRender();
  const [pending, setPending] = useState(() => delayRender(`Load Frame library page ${page}`));
  const seek = useCallback(() => {
    ref.current?.contentWindow?.postMessage({ type: 'contentkit.frame.seek', id: identity, seconds, measure: Boolean(onBoxes) }, '*');
  }, [identity, seconds, onBoxes]);

  useLayoutEffect(() => {
    const handle = pending ?? delayRender(`Seek Frame library page ${page}`);
    const acknowledge = (event) => {
      if (event.source !== ref.current?.contentWindow
        || event.data?.type !== 'contentkit.frame.ready' || event.data.id !== identity
        || event.data.seconds !== seconds) return;
      if (event.data.error) cancelRender(new Error(`${page}: ${event.data.error}`));
      else {
        // The boxes measured after this seek reach the presenter before the frame is captured.
        if (onBoxes && event.data.boxes) flushSync(() => onBoxes({ page, seconds, boxes: event.data.boxes }));
        continueRender(handle);
      }
      window.removeEventListener('message', acknowledge);
    };
    window.addEventListener('message', acknowledge);
    if (loaded.current) seek();
    return () => {
      window.removeEventListener('message', acknowledge);
      continueRender(handle);
    };
  }, [seconds, seek, identity, page]);

  return (
    <iframe
      ref={ref}
      title={`Frame ${page}`}
      sandbox="allow-scripts"
      src={staticFile(`kit-frame/${page}.html`)}
      onError={() => cancelRender(new Error(`Could not load Frame library page ${page}`))}
      onLoad={() => {
        loaded.current = true;
        setPending(null);
        seek();
      }}
      style={{
        position: 'absolute', left: 0, top: 0,
        width: designWidth, height: designHeight, display: 'block', border: 0,
        transformOrigin: '0 0', transform: `scale(${scale})`,
      }}
    />
  );
}

function BrandingOverlay({ seed, branding, assets, position, scale }) {
  if (!branding?.enabled) return null;
  const avatarSrc = branding.avatarAssetId && assets[branding.avatarAssetId]
    ? staticFile(assets[branding.avatarAssetId])
    : null;
  const label = branding.label;
  if (!avatarSrc && !label) return null;
  const pos = brandingPosition(seed);
  const avatarSize = 180 * scale;
  const watermarkStyle = {
    position: 'absolute',
    ...(pos.top !== undefined ? { top: typeof pos.top === 'number' ? pos.top * scale : pos.top } : {}),
    ...(pos.bottom !== undefined ? { bottom: pos.bottom * scale } : {}),
    ...(pos.left !== undefined ? { left: pos.left * scale } : {}),
    ...(pos.right !== undefined ? { right: pos.right * scale } : {}),
    transform: pos.transform,
    color: '#ffffff',
    opacity: 0.18,
    fontSize: 28 * scale,
    fontWeight: 700,
    letterSpacing: 2 * scale,
    fontFamily: '"Be Vietnam Pro", system-ui, sans-serif',
    mixBlendMode: 'difference',
    whiteSpace: 'nowrap',
    pointerEvents: 'none',
  };
  return (
    <>
      {avatarSrc && (
        <Img
          alt=""
          src={avatarSrc}
          style={{
            position: 'absolute',
            left: position.x * scale,
            top: position.y * scale,
            width: avatarSize,
            height: avatarSize,
            borderRadius: 9999,
            objectFit: 'cover',
            opacity: 0.5,
            pointerEvents: 'none',
          }}
        />
      )}
      {label && <div style={watermarkStyle}>{label}</div>}
    </>
  );
}

function BuyCtaOverlay({ variant, active, localFrame, durationFrames, fps, scale }) {
  if (variant !== 'ads-chibi' || !active) return null;
  const revealFrame = Math.max(0, durationFrames - Math.round(2 * fps));
  if (localFrame < revealFrame) return null;
  const elapsed = (localFrame - revealFrame) / Math.max(1, Math.round(0.34 * fps));
  const progress = Math.max(0, Math.min(1, elapsed));
  const opacity = progress;
  const translateY = (1 - progress) * 18 * scale;
  return (
    <div
      aria-label="Mua"
      style={{
        position: 'absolute',
        left: 48 * scale,
        bottom: 188 * scale,
        display: 'flex',
        alignItems: 'center',
        gap: 14 * scale,
        opacity,
        transform: `translateY(${translateY}px)`,
        filter: `drop-shadow(0 ${10 * scale}px ${24 * scale}px rgba(0,0,0,0.58))`,
        pointerEvents: 'none',
      }}
    >
      <span
        style={{
          display: 'grid',
          minWidth: 128 * scale,
          height: 72 * scale,
          placeItems: 'center',
          padding: `0 ${28 * scale}px`,
          border: `${2 * scale}px solid rgba(255,255,255,0.82)`,
          borderRadius: 999,
          background: 'linear-gradient(135deg, #ff2f72, #ff6b35)',
          color: '#ffffff',
          fontFamily: '"Be Vietnam Pro", Arial, sans-serif',
          fontWeight: 800,
          fontSize: 40 * scale,
          lineHeight: 1,
        }}
      >
        Mua
      </span>
    </div>
  );
}

function CaptionOverlay({ karaoke, options, scale, probe, frame }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const node = probe && ref.current;
    if (!node) return;
    const box = node.getBoundingClientRect();
    const words = [...node.children];
    console.log(`contentkit-probe ${JSON.stringify({ frame, caption: {
      x: box.left, y: box.top, width: box.width, height: box.height,
      lines: new Set(words.map((word) => word.offsetTop)).size,
      clipped: words.some((word) => word.offsetTop < 0 || word.offsetLeft < 0
        || word.offsetTop + word.offsetHeight > node.clientHeight || word.offsetLeft + word.offsetWidth > node.clientWidth),
    } })}`);
  });
  if (!karaoke?.words?.length || !options.enabled) return null;
  const styles = {
    kinetic: { fontSize: 42, background: 'rgba(12,16,24,0.78)', textTransform: 'none', accent: '#ffd54f' },
    impact: { fontSize: 46, background: 'rgba(12,16,24,0.86)', textTransform: 'uppercase', accent: '#ffd54f' },
    clean: { fontSize: 38, background: 'rgba(12,16,24,0.68)', textTransform: 'none', accent: '#7ef3d1' },
  }[options.style] ?? { fontSize: 42, background: 'rgba(12,16,24,0.78)', textTransform: 'none', accent: '#ffd54f' };

  const fontSize = Math.round(styles.fontSize * (karaoke.fontScale ?? 1) * scale * 10) / 10;
  const padY = Math.round(14 * scale);
  const padX = Math.round(26 * scale);
  const maxLines = options.maxLines ?? 2;
  const maxHeight = Math.ceil(fontSize * 1.28 * maxLines + padY * 2 + 6 * scale);

  return (
    <div
      ref={ref}
      data-style={options.style}
      data-safe-zone={options.safeZoneProfile}
      data-karaoke="true"
      style={{
        position: 'absolute',
        // `fill` takes the whole area (right of Chibi); `shrink` hugs the text, centered in the area.
        left: (options.fit === 'fill' ? options.x : options.x + options.width / 2) * scale,
        ...(options.topPx !== undefined ? { top: options.topPx * scale } : { bottom: options.bottomPx * scale }),
        transform: options.fit === 'fill' ? 'none' : 'translateX(-50%)',
        width: options.fit === 'fill' ? options.width * scale : 'max-content',
        maxWidth: options.boxWidth * scale,
        boxSizing: 'border-box',
        maxHeight,
        overflow: 'hidden',
        padding: `${padY}px ${padX}px`,
        borderRadius: Math.round(22 * scale),
        border: `${Math.max(1, Math.round(1.5 * scale))}px solid rgba(255,255,255,0.14)`,
        background: styles.background,
        boxShadow: `0 ${Math.round(10 * scale)}px ${Math.round(28 * scale)}px rgba(0,0,0,0.34)`,
        fontFamily: '"Be Vietnam Pro", system-ui, sans-serif',
        fontSize,
        fontWeight: 800,
        lineHeight: 1.28,
        color: '#ffffff',
        textAlign: 'center',
        textTransform: styles.textTransform,
        display: 'flex',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        alignContent: 'center',
        gap: `${Math.round(4 * scale)}px ${Math.round(11 * scale)}px`,
        pointerEvents: 'none',
      }}
    >
      {karaoke.words.map((word, index) => {
        const isActive = index === karaoke.active;
        const isSpoken = index < karaoke.active;
        const pct = isActive ? Math.round((karaoke.progress ?? 1) * 100) : 0;
        return (
          <span
            key={`${word}-${index}`}
            style={{
              position: 'relative',
              display: 'inline-block',
              color: isActive ? 'rgba(255,255,255,0.58)' : isSpoken ? '#ffffff' : 'rgba(255,255,255,0.62)',
              opacity: isSpoken ? 0.96 : 1,
              transform: isActive ? 'scale(1.04)' : 'none',
              textShadow: isActive ? `0 0 ${Math.round(14 * scale)}px rgba(255,213,79,0.45)` : '0 1px 2px rgba(0,0,0,0.35)',
              overflowWrap: 'anywhere',
            }}
          >
            <span>{word}</span>
            {isActive ? (
              <span
                aria-hidden
                style={{
                  position: 'absolute',
                  inset: 0,
                  backgroundImage: `linear-gradient(90deg, ${styles.accent} 0%, ${styles.accent} ${pct}%, transparent ${pct + 0.01}%, transparent 100%)`,
                  WebkitBackgroundClip: 'text',
                  backgroundClip: 'text',
                  color: 'transparent',
                  pointerEvents: 'none',
                }}
              >
                {word}
              </span>
            ) : null}
          </span>
        );
      })}
    </div>
  );
}

function FrameChibiOverlay({
  chibiState,
  chibiConfig,
  chibiLayout,
  zone,
  assets,
  style,
  measuredBoxes,
  designWidth,
  designHeight,
  scale,
}) {
  if (!chibiState || !chibiConfig) return null;
  const geo = chibiLayoutGeometry(chibiLayout, designWidth, designHeight, zone);
  const pose = chibiState.pose;
  const accent = style?.accent ?? '#89ead1';
  const stroke = Math.max(2, 5 * scale);

  const poseEntries = [
    ['neutral', chibiConfig.neutralAssetId],
    ['point-right', chibiConfig.pointRightAssetId],
    ...(chibiConfig.pointLeftAssetId ? [['point-left', chibiConfig.pointLeftAssetId]] : []),
  ].filter(([, assetId]) => assetId && assets?.[assetId]);

  const rawHighlight = chibiState.highlight;
  const highlightBox = rawHighlight
    ? (rawHighlight.x !== undefined
      ? { x: rawHighlight.x, y: rawHighlight.y, width: rawHighlight.width, height: rawHighlight.height }
      : (rawHighlight.targetId ? measuredBoxes?.[rawHighlight.targetId] ?? null : null))
    : null;

  let pointer = null;
  if (highlightBox && (pose === 'point-right' || pose === 'point-left')) {
    const origin = pose === 'point-left' ? geo.leftFinger : geo.rightFinger;
    const endX = geo.placement === 'bottom-center'
      ? highlightBox.x + highlightBox.width / 2
      : highlightBox.x;
    const endY = geo.placement === 'bottom-center'
      ? highlightBox.y + highlightBox.height
      : highlightBox.y + highlightBox.height / 2;
    const sx = origin.x * scale;
    const sy = origin.y * scale;
    const ex = endX * scale;
    const ey = endY * scale;
    pointer = { sx, sy, ex, ey, dx: ex - sx, dy: ey - sy };
  }

  return (
    <div
      data-chibi-pose={pose}
      data-chibi-placement={geo.placement}
      style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
    >
      {highlightBox && (
        <div
          aria-hidden
          data-chibi-highlight={rawHighlight?.targetId ?? 'box'}
          style={{
            position: 'absolute',
            left: highlightBox.x * scale,
            top: highlightBox.y * scale,
            width: highlightBox.width * scale,
            height: highlightBox.height * scale,
            boxSizing: 'border-box',
            border: `${stroke}px solid ${accent}`,
            borderRadius: 18 * scale,
            boxShadow: `0 0 ${16 * scale}px ${accent}`,
            pointerEvents: 'none',
          }}
        />
      )}
      {pointer && (
        <>
          <div
            aria-hidden
            data-chibi-pointer="line"
            style={{
              position: 'absolute',
              left: pointer.sx,
              top: pointer.sy,
              width: Math.hypot(pointer.dx, pointer.dy),
              height: stroke * 0.75,
              background: accent,
              borderRadius: stroke,
              transform: `rotate(${Math.atan2(pointer.dy, pointer.dx)}rad)`,
              transformOrigin: '0 50%',
              pointerEvents: 'none',
            }}
          />
          <div
            aria-hidden
            data-chibi-pointer="dot"
            style={{
              position: 'absolute',
              left: pointer.ex - 6 * scale,
              top: pointer.ey - 6 * scale,
              width: 12 * scale,
              height: 12 * scale,
              borderRadius: 9999,
              background: accent,
              pointerEvents: 'none',
            }}
          />
        </>
      )}
      {poseEntries.map(([poseName, assetId]) => (
        <Img
          key={poseName}
          alt=""
          data-pose-img={poseName}
          src={staticFile(assets[assetId])}
          style={{
            position: 'absolute',
            left: geo.left * scale,
            top: geo.top * scale,
            width: geo.width * scale,
            height: geo.height * scale,
            objectFit: 'contain',
            objectPosition: 'center bottom',
            opacity: pose === poseName ? 1 : 0,
            filter: `drop-shadow(0 0 ${stroke * 1.5}px ${accent})`,
            pointerEvents: 'none',
          }}
        />
      ))}
    </div>
  );
}

/** Frames of the legacy browser intro over the first frame: its duration, at most the frame less 0.2 s (frame-browser-intro.mjs). */
function browserIntroFramesFor(intro, firstWindow, fps) {
  if (!intro?.url) return 0;
  const requested = Number.isFinite(intro.durationSeconds) ? intro.durationSeconds : 3.2;
  const available = (firstWindow.endFrame - firstWindow.startFrame) / fps;
  return Math.round(Math.max(1.2, Math.min(requested, Math.max(1.2, available - 0.2))) * fps);
}

const MIN_TARGET = 12;

/** A measured target the presenter can point at: inside the frame and big enough to see. */
function usableTarget(box, width, height) {
  return Boolean(box) && box.width >= MIN_TARGET && box.height >= MIN_TARGET
    && box.x >= -0.5 && box.y >= -0.5 && box.x + box.width <= width + 0.5 && box.y + box.height <= height + 0.5;
}

/**
 * Chibi of a generated Frame page in the shared presenter zone. It points at
 * the box the page clock measured for chibi.highlight.targetId on this very
 * frame; a missing, hidden, tiny or off-frame target leaves it neutral with no arrow.
 */
function ZonePresenter({ chibiState, measured, page, seconds, zone, renderer, assets, style, scale, designWidth, designHeight, probe, frame }) {
  const targetId = chibiState?.highlight?.targetId ?? null;
  const fresh = Boolean(measured) && measured.page === page && measured.seconds === seconds;
  const raw = chibiState?.pose === 'point-right' && targetId && fresh ? measured.boxes[targetId] : null;
  const box = usableTarget(raw, designWidth, designHeight) ? raw : null;
  const pose = box ? 'point-right' : 'neutral';
  useLayoutEffect(() => {
    if (!probe || !fresh) return;
    console.log(`contentkit-probe ${JSON.stringify({ frame, presenter: { page, targetId, pose, box, arrow: box ? presenterArrow(box, zone) : null } })}`);
  });
  return <TourPresenter cue={{ pose }} zone={zone} renderer={renderer} assets={assets} style={style} shutter={0} unit={scale}
    highlight={box && { left: box.x * scale, top: box.y * scale, width: box.width * scale, height: box.height * scale }} />;
}

function FrameComposition({ scenes, timing, cues, assets, frameConfig, renderer, style, library, browserIntro, presenterZone, probe }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const scale = width / 1080;
  const designWidth = 1080;
  const designHeight = Math.round(height / scale);
  const windows = useMemo(
    () => frameWindows(scenes, timing, frameConfig?.transition),
    [scenes, timing, frameConfig?.transition],
  );
  const { window, localFrame } = frameAt(frame, windows);
  // Library packs run at a rate bounded to [0.5, 2] (libraryClock); real-time packs at 1x.
  const libraryRate = library && (library.playback === 'real-time' ? { rate: 1 }
    : libraryClock(Math.max(1, window.endFrame - window.startFrame - 1) / fps, library.seconds));
  const librarySeconds = library && libraryTimeAt(localFrame / fps, libraryRate, library.seconds);
  // frame-ai pages run GSAP timelines: the page clock is seeked to the time since the frame started, as legacy recorded it.
  const introFrames = browserIntroFramesFor(browserIntro, windows[0], fps);
  const transition = frameTransitionAt(localFrame, window.transition, fps);
  const sample = frame * timing.sampleRate / fps;
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const code = library && window.layout?.kind === 'code' ? window.layout.lines : null;
  const captions = captionStyleFor(window, frameConfig?.captions);
  // frame-ai pages: Chibi only when the plan gives the scenes presenter cues (Chibi on for the run).
  const scripted = Boolean(frameConfig?.scripted);
  const hasChibi = Boolean(renderer?.chibi) && (!scripted || scenes.some(({ chibi }) => chibi));
  const zonePresenter = Boolean(hasChibi && scripted && presenterZone);
  const captionOpts = captionPlacement(captions, frameConfig.overlay.caption, designHeight);
  const karaoke = captions.enabled ? karaokeCaption(cues, cue, sample, captionOpts) : null;
  const brandingEnabled = window.overlay?.branding ?? frameConfig?.branding?.enabled ?? false;
  const branding = {
    ...frameConfig?.branding,
    enabled: brandingEnabled,
    // A branded run has its label resolved already, for scenes without a layout as well.
    ...(!frameConfig?.branding?.resolved && window.layout && style?.brandLabel !== undefined && { label: style.brandLabel }),
    ...(window.overlay?.label !== undefined ? { label: window.overlay.label } : {}),
  };
  const isFinalWindow = window.index === windows.length - 1;
  const buyCtaActive = window.overlay?.buyCta ?? (isFinalWindow && frameConfig?.variant === 'ads-chibi');
  const effectiveStyle = useMemo(() => ({
    background: '#163453',
    accent: '#89ead1',
    ...(frameConfig?.palette ?? {}),
    ...(style ?? {}),
  }), [frameConfig?.palette, style]);
  const chibiState = hasChibi ? frameChibiStateAt(frame, window, cues, timing) : null;
  const [measuredByPage, setMeasuredByPage] = useState({});
  const [measured, setMeasured] = useState(null);
  const handleMeasuredBoxes = useCallback((pageId, boxes) => {
    setMeasuredByPage((prev) => ({ ...prev, [pageId]: boxes }));
  }, []);

  return (
    <AbsoluteFill style={{ background: hasChibi ? effectiveStyle.background : '#08090d', overflow: 'hidden', pointerEvents: 'none' }}>
      {library || scripted ? (
        <LibraryPage
          key={library ? window.id : window.page}
          page={library ? window.id : window.page}
          seconds={library ? librarySeconds : localFrame / fps}
          onBoxes={zonePresenter ? setMeasured : undefined}
          designWidth={designWidth}
          designHeight={designHeight}
          scale={scale}
        />
      ) : <FramePage
        key={window.page}
        page={window.page}
        designWidth={designWidth}
        designHeight={designHeight}
        scale={scale}
        highlightTargetId={chibiState?.highlight?.targetId ?? null}
        style={hasChibi ? effectiveStyle : null}
        onMeasuredBoxes={hasChibi ? handleMeasuredBoxes : null}
      />}
      {transition.active && (
        <AbsoluteFill
          style={{
            background: transition.color,
            opacity: transition.opacity,
            transform: transition.transform,
          }}
        />
      )}
      {zonePresenter && (
        <ZonePresenter chibiState={chibiState} measured={measured} page={window.page} seconds={localFrame / fps}
          zone={presenterZone} renderer={renderer} assets={assets} style={effectiveStyle} scale={scale}
          designWidth={designWidth} designHeight={designHeight} probe={probe} frame={frame} />
      )}
      {hasChibi && !zonePresenter && (
        <FrameChibiOverlay
          chibiState={chibiState}
          chibiConfig={renderer.chibi}
          chibiLayout={frameConfig?.chibiLayout}
          zone={presenterZone}
          assets={assets}
          style={effectiveStyle}
          measuredBoxes={measuredByPage[window.page]}
          designWidth={designWidth}
          designHeight={designHeight}
          scale={scale}
        />
      )}
      <BuyCtaOverlay
        variant={frameConfig?.variant}
        active={buyCtaActive}
        localFrame={localFrame}
        durationFrames={window.endFrame - window.startFrame}
        fps={fps}
        scale={scale}
      />
      {introFrames > 0 && (
        <Sequence durationInFrames={introFrames}>
          <AbsoluteFill style={{ transform: `scale(${scale})`, transformOrigin: '0 0', width: designWidth, height: designHeight }}>
            <BrowserIntro intro={browserIntro} theme="repo" durationInFrames={introFrames} />
          </AbsoluteFill>
        </Sequence>
      )}
      <BrandingOverlay seed={window.id} branding={branding} assets={assets} position={frameConfig.overlay.logo} scale={scale} />
      {code && <pre style={{ position: 'absolute', left: '5%', right: '5%', top: '8%',
        margin: 0, padding: 24 * scale, borderRadius: 18 * scale, color: '#a9f4dc', background: '#071524ef',
        font: `${23 * scale}px/1.35 monospace`, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
        {code.join('\n')}
      </pre>}
      <CaptionOverlay karaoke={karaoke} options={captionOpts} scale={scale} probe={probe} frame={frame} />
    </AbsoluteFill>
  );
}

function Root() {
  return (
    <Composition
      id="frame"
      component={FrameComposition}
      width={720}
      height={1280}
      fps={30}
      durationInFrames={1}
      defaultProps={{}}
      calculateMetadata={({ props }) => ({
        width: props.renderer.width,
        height: props.renderer.height,
        fps: props.renderer.fps,
        durationInFrames: props.timing.totalFrames,
      })}
    />
  );
}

registerRoot(Root);
