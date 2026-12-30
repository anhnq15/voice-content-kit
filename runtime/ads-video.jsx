import React, { useEffect, useMemo } from 'react';
import {
  AbsoluteFill,
  Composition,
  Img,
  interpolate,
  registerRoot,
  staticFile,
  useCurrentFrame,
  useDelayRender,
  useVideoConfig,
} from 'remotion';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/be-vietnam-pro/900.css';
import { karaokeCaption } from './repo-caption.mjs';
import {
  adsCueAtFrame,
  adsSafeArea,
  adsSceneAtFrame,
  adsTypography,
  adsVisualTheme,
  adsWindows,
  contrastRatio,
} from './ads-layout.mjs';

function CustomFontLoader({ font }) {
  const { delayRender, continueRender, cancelRender } = useDelayRender();
  useEffect(() => {
    if (!font) return undefined;
    const handle = delayRender(`Load snapshot font ${font.family}`);
    document.fonts.ready.then((fonts) => {
      if ([...fonts].some((entry) => entry.family.replace(/^["']|["']$/g, '') === font.family && entry.status === 'error')) {
        cancelRender(new Error(`Ads snapshot font failed to load: ${font.assetId}`));
      } else {
        continueRender(handle);
      }
    }, cancelRender);
    return undefined;
  }, [font, delayRender, continueRender, cancelRender]);

  if (!font) return null;
  const src = staticFile(font.file);
  const css = `@font-face { font-family: "${font.family}"; src: url("${src}") format("${font.format}"); font-weight: 100 900; font-style: normal; font-display: block; }`;
  return <style>{css}</style>;
}

function SceneBackdrop({ scene, assets, heroImageAssetId, localFrame, durationInFrames, theme }) {
  if (scene.type === 'benefits' && Array.isArray(scene.data.imageAssetIds) && scene.data.imageAssetIds.length > 0) {
    const ids = scene.data.imageAssetIds;
    const segment = Math.max(1, durationInFrames / ids.length);
    const fade = Math.min(8, Math.max(2, Math.floor(segment * 0.25)));
    return (
      <>
        {ids.map((id, i) => {
          const start = i * segment;
          const end = (i + 1) * segment;
          let opacity = 1;
          if (ids.length > 1) {
            if (i === 0) {
              opacity = interpolate(localFrame, [end - fade, end], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
            } else if (i === ids.length - 1) {
              opacity = interpolate(localFrame, [start - fade, start], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
            } else {
              opacity = interpolate(localFrame, [start - fade, start, end - fade, end], [0, 1, 1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
            }
          }
          const scale = interpolate(localFrame, [start, end], [1.0, 1.04], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
          return (
            <Img key={`${id}-${i}`} src={staticFile(assets[id])} alt=""
              style={{
                position: 'absolute', inset: 0, width: '100%', height: '100%',
                objectFit: 'cover', opacity, transform: `scale(${scale})`,
              }} />
          );
        })}
      </>
    );
  }

  const imageId = scene.data?.imageAssetId ?? (scene.type === 'cta' ? heroImageAssetId : null);
  if (!imageId || !assets[imageId]) {
    return <AbsoluteFill style={{ background: theme.background }} />;
  }
  const zoom = interpolate(localFrame, [0, Math.max(1, durationInFrames)], [1.0, 1.04], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  return (
    <Img src={staticFile(assets[imageId])} alt=""
      style={{
        position: 'absolute', inset: 0, width: '100%', height: '100%',
        objectFit: 'cover', transform: `scale(${zoom})`,
      }} />
  );
}

function ProgressChrome({ index, total, safeArea, theme, fontFamily }) {
  const { progressTop, progressHeight, left, right, unit } = safeArea;
  return (
    <div aria-hidden style={{ position: 'absolute', top: progressTop, left, right, zIndex: 20 }}>
      <div style={{ display: 'flex', gap: Math.max(4, Math.round(unit * 0.01)) }}>
        {Array.from({ length: total }).map((_, i) => (
          <div key={i} style={{
            flex: 1,
            height: progressHeight,
            borderRadius: 99,
            background: i === index
              ? theme.accentColor
              : i < index
                ? 'rgba(255, 255, 255, 0.58)'
                : 'rgba(255, 255, 255, 0.24)',
          }} />
        ))}
      </div>
      <div style={{
        marginTop: Math.max(4, Math.round(unit * 0.01)),
        display: 'flex',
        justifyContent: 'flex-end',
        fontFamily,
        fontWeight: 700,
        fontSize: Math.max(9, Math.round(unit * 0.024)),
        color: '#FFFFFF',
        textShadow: '0 1px 4px rgba(0, 0, 0, 0.75)',
      }}>
        <span>
          <span style={{ color: theme.accentColor }}>{String(index + 1).padStart(2, '0')}</span>
          {' / '}
          {String(total).padStart(2, '0')}
        </span>
      </div>
    </div>
  );
}

function TemplateDecoration({ theme, safeArea }) {
  if (theme.key !== 'poster') return null;
  const corner = Math.max(24, Math.round(safeArea.unit * 0.10));
  return (
    <div aria-hidden style={{
      position: 'absolute',
      top: -Math.round(corner * 0.45),
      right: -Math.round(corner * 0.45),
      width: corner,
      height: corner,
      background: theme.accentColor,
      transform: 'rotate(45deg)',
      zIndex: 10,
    }} />
  );
}

function SceneCard({ scene, product, theme, typo, safeArea, fontFamily }) {
  const radius = Math.max(8, Math.round(safeArea.unit * theme.radiusFactor));
  const accentInk = contrastRatio('#111111', theme.accentColor) >= contrastRatio('#FFFFFF', theme.accentColor)
    ? '#111111'
    : '#FFFFFF';
  const titleStyle = {
    fontFamily,
    color: theme.titleColor,
    fontSize: typo.titleSize,
    fontWeight: 900,
    lineHeight: 1.14,
    margin: 0,
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
    ...(theme.titleUppercase ? { textTransform: 'uppercase' } : {}),
  };
  const bodyStyle = {
    fontFamily,
    color: theme.bodyColor,
    fontSize: typo.bodySize,
    fontWeight: 700,
    lineHeight: 1.24,
    overflowWrap: 'anywhere',
    wordBreak: 'break-word',
  };
  const surfaceStyle = {
    boxSizing: 'border-box',
    width: '100%',
    maxHeight: '100%',
    overflow: 'hidden',
    background: theme.panelColor,
    border: `${theme.borderWidth}px solid ${theme.borderColor}`,
    borderRadius: radius,
    padding: `${typo.padY}px ${typo.padX}px`,
    boxShadow: theme.key === 'pop'
      ? `${Math.max(3, Math.round(safeArea.unit * 0.008))}px ${Math.max(3, Math.round(safeArea.unit * 0.008))}px 0 #111111`
      : '0 10px 28px rgba(0, 0, 0, 0.32)',
    display: 'flex',
    flexDirection: 'column',
    gap: typo.gap,
  };

  if (scene.type === 'hook') {
    return (
      <section data-ads-scene="hook" style={{ ...surfaceStyle, textAlign: 'center' }}>
        <h1 style={titleStyle}>{scene.data.hook}</h1>
      </section>
    );
  }

  if (scene.type === 'problem') {
    return (
      <section data-ads-scene="problem" style={surfaceStyle}>
        <h2 style={titleStyle}>{scene.data.heading}</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: Math.max(4, Math.round(typo.gap * 0.75)) }}>
          {scene.data.pains.map((pain, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: Math.max(6, Math.round(typo.gap * 0.8)) }}>
              <span style={{
                flexShrink: 0,
                width: Math.max(10, Math.round(typo.bodySize * 0.75)),
                height: Math.max(10, Math.round(typo.bodySize * 0.75)),
                marginTop: Math.round(typo.bodySize * 0.22),
                borderRadius: '50%',
                background: '#F87171',
                color: '#111111',
                fontSize: Math.max(8, Math.round(typo.bodySize * 0.55)),
                fontWeight: 900,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}>×</span>
              <span style={bodyStyle}>{pain}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (scene.type === 'product') {
    return (
      <section data-ads-scene="product" style={{ ...surfaceStyle, textAlign: 'center' }}>
        <h2 style={titleStyle}>{scene.data.heading}</h2>
        {scene.data.tagline && <div style={bodyStyle}>{scene.data.tagline}</div>}
      </section>
    );
  }

  if (scene.type === 'benefits') {
    return (
      <section data-ads-scene="benefits" style={surfaceStyle}>
        <h2 style={titleStyle}>{scene.data.heading}</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: Math.max(4, Math.round(typo.gap * 0.75)) }}>
          {scene.data.items.map((item, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: Math.max(6, Math.round(typo.gap * 0.8)) }}>
              <span style={{
                flexShrink: 0,
                minWidth: Math.max(12, Math.round(typo.bodySize * 0.82)),
                height: Math.max(12, Math.round(typo.bodySize * 0.82)),
                marginTop: Math.round(typo.bodySize * 0.18),
                borderRadius: 99,
                background: theme.accentColor,
                color: accentInk,
                fontSize: Math.max(8, Math.round(typo.bodySize * 0.52)),
                fontWeight: 900,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '0 3px',
              }}>{item.badge || '+'}</span>
              <span style={bodyStyle}>{item.text}</span>
            </div>
          ))}
        </div>
      </section>
    );
  }

  if (scene.type === 'social-proof') {
    return (
      <section data-ads-scene="social-proof" style={surfaceStyle}>
        <h2 style={titleStyle}>{scene.data.heading}</h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: typo.gap }}>
          {scene.data.quotes.map((quote, i) => (
            <div key={i} style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              {quote.rating && (
                <div style={{ color: '#FBBF24', fontSize: typo.metaSize, fontWeight: 900, letterSpacing: 1 }}>
                  {'★'.repeat(quote.rating)}
                </div>
              )}
              <div style={bodyStyle}>"{quote.text}"</div>
              {quote.author && (
                <div style={{ ...bodyStyle, fontSize: typo.metaSize, opacity: 0.82 }}>— {quote.author}</div>
              )}
            </div>
          ))}
        </div>
      </section>
    );
  }

  // CTA scene: never render price/discount numbers per platform ad policy.
  const ctaLine = scene.data.ctaText ?? product?.ctaText;
  return (
    <section data-ads-scene="cta" style={{ ...surfaceStyle, textAlign: 'center', alignItems: 'center' }}>
      <h2 style={titleStyle}>{scene.data.heading}</h2>
      {ctaLine && (
        <div style={{
          boxSizing: 'border-box',
          width: '100%',
          background: theme.accentColor,
          color: accentInk,
          fontFamily,
          fontSize: typo.ctaSize,
          fontWeight: 900,
          lineHeight: 1.22,
          borderRadius: Math.max(8, Math.round(radius * 0.7)),
          padding: `${Math.max(6, Math.round(typo.padY * 0.65))}px ${Math.max(8, Math.round(typo.padX * 0.75))}px`,
          overflowWrap: 'anywhere',
          wordBreak: 'break-word',
        }}>
          {ctaLine}
        </div>
      )}
      {scene.data.urgency && (
        <div style={{ ...bodyStyle, fontSize: typo.metaSize }}>{scene.data.urgency}</div>
      )}
    </section>
  );
}

function measureTextLengths(scene, product) {
  const heading = scene.data?.hook ?? scene.data?.heading ?? '';
  let bodyLength = 0;
  if (scene.type === 'problem') bodyLength = scene.data.pains.join(' ').length;
  else if (scene.type === 'product') bodyLength = (scene.data.tagline ?? '').length;
  else if (scene.type === 'benefits') bodyLength = scene.data.items.map((item) => item.text).join(' ').length;
  else if (scene.type === 'social-proof') bodyLength = scene.data.quotes.map((q) => q.text).join(' ').length;
  else if (scene.type === 'cta') bodyLength = (scene.data.urgency ?? '').length;
  const ctaLength = scene.type === 'cta' ? (scene.data.ctaText ?? product?.ctaText ?? '').length : 0;
  return { headingLength: heading.length, bodyLength, ctaLength };
}

function AdsVideo({ scenes, timing, cues, assets, ads, style }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const windows = useMemo(() => adsWindows(scenes, timing), [scenes, timing]);
  const { scene, index, localFrame } = adsSceneAtFrame(frame, windows);
  const sample = frame * timing.sampleRate / fps;
  const cue = adsCueAtFrame(frame, timing, cues);
  const karaoke = karaokeCaption(cues, cue, sample, { maxWords: 8, maxChars: 42 });
  const hasCaptions = Array.isArray(cues) && cues.length > 0;
  const safeArea = adsSafeArea({ width, height, hasCaptions });
  const mergedPalette = {
    ...(style?.background && !ads?.palette?.background ? {} : {}),
    ...(ads?.palette ?? {}),
  };
  const theme = adsVisualTheme(ads?.visualTemplate ?? 'glass', mergedPalette);
  const fontFamily = ads?.font ? `"${ads.font.family}", "Be Vietnam Pro", sans-serif` : '"Be Vietnam Pro", sans-serif';
  const lengths = measureTextLengths(scene, ads?.product);
  const typo = adsTypography({
    width,
    height,
    visualTemplate: theme.key,
    ...lengths,
  });

  return (
    <AbsoluteFill style={{ background: theme.background, overflow: 'hidden', fontFamily }}>
      <CustomFontLoader font={ads?.font} />
      <SceneBackdrop
        scene={scene}
        assets={assets}
        heroImageAssetId={ads?.heroImageAssetId}
        localFrame={localFrame}
        durationInFrames={scene.durationInFrames}
        theme={theme}
      />
      <AbsoluteFill style={{ background: theme.scrim, pointerEvents: 'none' }} />
      <TemplateDecoration theme={theme} safeArea={safeArea} />
      <ProgressChrome index={index} total={windows.length} safeArea={safeArea} theme={theme} fontFamily={fontFamily} />

      <main style={{
        position: 'absolute',
        left: safeArea.left,
        right: safeArea.right,
        top: safeArea.top,
        bottom: safeArea.panelBottom,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: scene.type === 'hook' ? 'center' : 'flex-end',
        overflow: 'hidden',
        zIndex: 15,
      }}>
        <SceneCard
          scene={scene}
          product={ads?.product}
          theme={theme}
          typo={typo}
          safeArea={safeArea}
          fontFamily={fontFamily}
        />
      </main>

      {ads?.watermark && (
        <div aria-hidden style={{
          position: 'absolute',
          top: safeArea.progressTop + safeArea.progressHeight + Math.max(4, Math.round(safeArea.unit * 0.01)),
          left: safeArea.left,
          fontFamily,
          fontSize: Math.max(9, Math.round(safeArea.unit * 0.022)),
          fontWeight: 700,
          color: 'rgba(255, 255, 255, 0.78)',
          textShadow: '0 1px 4px rgba(0, 0, 0, 0.75)',
          zIndex: 20,
        }}>
          {ads.watermark}
        </div>
      )}

      {karaoke && (
        <div style={{
          position: 'absolute',
          bottom: safeArea.captionBottom,
          left: safeArea.left,
          right: safeArea.right,
          maxHeight: safeArea.captionMaxHeight,
          overflow: 'hidden',
          display: 'flex',
          justifyContent: 'center',
          zIndex: 25,
          pointerEvents: 'none',
        }}>
          <div style={{
            width: 'fit-content',
            maxWidth: '100%',
            padding: `${Math.max(8, Math.round(safeArea.unit * 0.011))}px ${Math.max(14, Math.round(safeArea.unit * 0.022))}px`,
            borderRadius: Math.max(12, Math.round(safeArea.unit * 0.018)),
            border: '1px solid rgba(255,255,255,0.14)',
            background: 'rgba(12,16,24,0.8)',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            alignItems: 'center',
            gap: `${Math.max(3, Math.round(safeArea.unit * 0.004))}px ${Math.max(6, Math.round(safeArea.unit * 0.009))}px`,
            fontFamily,
            fontSize: Math.round(typo.captionSize * (karaoke.fontScale ?? 1) * 10) / 10,
            fontWeight: 800,
            lineHeight: 1.28,
            color: '#FFFFFF',
          }}>
            {karaoke.words.map((word, idx) => {
              const isActive = idx === karaoke.active;
              const isSpoken = idx < karaoke.active;
              const pct = isActive ? Math.round((karaoke.progress ?? 1) * 100) : 0;
              return (
                <span key={`${word}-${idx}`} style={{
                  position: 'relative',
                  display: 'inline-block',
                  color: isActive ? 'rgba(255,255,255,0.58)' : isSpoken ? '#FFFFFF' : 'rgba(255,255,255,0.62)',
                  transform: isActive ? 'scale(1.04)' : 'none',
                  overflowWrap: 'anywhere',
                }}>
                  <span>{word}</span>
                  {isActive ? (
                    <span aria-hidden style={{
                      position: 'absolute',
                      inset: 0,
                      backgroundImage: `linear-gradient(90deg, #ffd54f 0%, #ffd54f ${pct}%, transparent ${pct + 0.01}%, transparent 100%)`,
                      WebkitBackgroundClip: 'text',
                      backgroundClip: 'text',
                      color: 'transparent',
                      pointerEvents: 'none',
                    }}>
                      {word}
                    </span>
                  ) : null}
                </span>
              );
            })}
          </div>
        </div>
      )}
    </AbsoluteFill>
  );
}

function Root() {
  return (
    <Composition
      id="ads-video"
      component={AdsVideo}
      width={1080}
      height={1920}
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
