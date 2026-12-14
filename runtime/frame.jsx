import React, { useMemo } from 'react';
import {
  AbsoluteFill, Composition, IFrame, Img, registerRoot, staticFile, useCurrentFrame, useDelayRender, useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/be-vietnam-pro/800.css';
import {
  brandingPosition,
  captionStyleFor,
  frameAt,
  frameTransitionAt,
  frameWindows,
} from './frame-timeline.mjs';

function FramePage({ page, designWidth, designHeight, scale }) {
  const { cancelRender, continueRender, delayRender } = useDelayRender();
  return (
    <IFrame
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
        const handle = delayRender(`Load Frame snapshot fonts for ${page}`);
        doc.fonts.ready.then((fonts) => {
          if ([...fonts].some((font) => font.status === 'error')) {
            cancelRender(new Error(`Frame page contains an unreadable font: ${page}`));
          } else {
            continueRender(handle);
          }
        }, cancelRender);
      }}
      style={{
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

function BrandingOverlay({ seed, branding, assets, scale }) {
  if (!branding?.enabled) return null;
  const avatarSrc = branding.avatarAssetId && assets[branding.avatarAssetId]
    ? staticFile(assets[branding.avatarAssetId])
    : null;
  const label = branding.label;
  if (!avatarSrc && !label) return null;
  const pos = brandingPosition(seed);
  const avatarSize = 180 * scale;
  const margin = 60 * scale;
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
            bottom: margin,
            right: margin,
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

function CaptionOverlay({ cue, options, scale }) {
  if (!cue || !options.enabled) return null;
  const styles = {
    kinetic: { fontSize: 56 * scale, background: 'rgba(10,10,14,0.72)', textTransform: 'none' },
    impact: { fontSize: 64 * scale, background: 'rgba(10,10,14,0.84)', textTransform: 'uppercase' },
    clean: { fontSize: 50 * scale, background: 'rgba(10,10,14,0.58)', textTransform: 'none' },
  }[options.style] ?? { fontSize: 56 * scale, background: 'rgba(10,10,14,0.72)', textTransform: 'none' };

  return (
    <div
      data-style={options.style}
      data-safe-zone={options.safeZoneProfile}
      style={{
        position: 'absolute',
        left: '50%',
        bottom: options.bottomPx * scale,
        transform: 'translateX(-50%)',
        width: `min(${760 * scale}px, calc(100% - ${320 * scale}px))`,
        padding: `${18 * scale}px ${34 * scale}px`,
        borderRadius: 28 * scale,
        background: styles.background,
        fontFamily: '"Be Vietnam Pro", system-ui, sans-serif',
        fontSize: styles.fontSize,
        fontWeight: 800,
        lineHeight: 1.25,
        color: '#ffffff',
        textAlign: 'center',
        textTransform: styles.textTransform,
        overflowWrap: 'anywhere',
        pointerEvents: 'none',
      }}
    >
      {cue.text}
    </div>
  );
}

function FrameComposition({ scenes, timing, cues, assets, frameConfig }) {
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
  const transition = frameTransitionAt(localFrame, window.transition, fps);
  const sample = frame * timing.sampleRate / fps;
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const captionOpts = captionStyleFor(window, frameConfig?.captions);
  const brandingEnabled = window.overlay?.branding ?? frameConfig?.branding?.enabled ?? false;
  const branding = {
    ...frameConfig?.branding,
    enabled: brandingEnabled,
    ...(window.overlay?.label !== undefined ? { label: window.overlay.label } : {}),
  };
  const isFinalWindow = window.index === windows.length - 1;
  const buyCtaActive = window.overlay?.buyCta ?? (isFinalWindow && frameConfig?.variant === 'ads-chibi');

  return (
    <AbsoluteFill style={{ background: '#08090d', overflow: 'hidden', pointerEvents: 'none' }}>
      <FramePage
        key={window.page}
        page={window.page}
        designWidth={designWidth}
        designHeight={designHeight}
        scale={scale}
      />
      {transition.active && (
        <AbsoluteFill
          style={{
            background: transition.color,
            opacity: transition.opacity,
            transform: transition.transform,
          }}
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
      <BrandingOverlay seed={window.id} branding={branding} assets={assets} scale={scale} />
      <CaptionOverlay cue={cue} options={captionOpts} scale={scale} />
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
