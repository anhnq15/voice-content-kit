import React from 'react';
import { AbsoluteFill, Composition, Img, interpolate, registerRoot, spring, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/700.css';
import '@fontsource/be-vietnam-pro/900.css';
import { SlideBody } from './slide-layouts.jsx';
import { repoCaption } from './repo-caption.mjs';

const githubMark = 'M8 0C3.58 0 0 3.64 0 8.13c0 3.59 2.29 6.64 5.47 7.71.4.08.55-.18.55-.39 0-.19-.01-.84-.01-1.53-2.01.38-2.53-.5-2.69-.96-.09-.23-.48-.96-.82-1.15-.28-.15-.67-.52-.01-.53.72.05 1.1.74 1.1.74.63 1.09 1.65.77 2.05.59.06-.46.26-.77.46-.95-1.6-.18-3.29-.82-3.29-3.61 0-.79.28-1.44.74-1.95-.08-.18-.32-.93.08-1.93 0 0 .61-.2 2 .75a6.75 6.75 0 0 1 3.64 0c1.39-.95 2-.75 2-.75.4 1 .16 1.75.08 1.93.46.51.74 1.16.74 1.95 0 2.8-1.69 3.43-3.3 3.61.26.23.49.67.49 1.35 0 .98-.01 1.77-.01 2.01 0 .21.14.47.55.39A8.15 8.15 0 0 0 16 8.13C16 3.64 12.42 0 8 0Z';

function RepoCard({ layout, cue, assets, branding, chibi, style, sceneFrame, sample, unit }) {
  const { fps } = useVideoConfig();
  const enter = interpolate(sceneFrame, [0, Math.round(fps * 0.4)], [0, 1], { extrapolateRight: 'clamp' });
  const logoScale = spring({ frame: sceneFrame, fps, durationInFrames: Math.round(fps * 0.65),
    config: { damping: 11, stiffness: 150 } });
  const label = style.brandLabel ?? branding.label;
  const accent = '#ff7a2f';
  const panel = {
    padding: unit * 0.052, borderRadius: unit * 0.034, background: '#101928d9',
    border: '1px solid #a9bad43d', boxShadow: '0 18px 65px #020614a0',
  };
  const caption = repoCaption(cue, sample);
  const pointing = layout.kind === 'workflow' || layout.kind === 'code';
  return (
    <AbsoluteFill style={{ color: '#f4f7fb', background: '#080d19', fontFamily: 'Be Vietnam Pro' }}>
      <Img src={staticFile(assets[branding.backgroundAssetId])}
        style={{ position: 'absolute', width: '100%', height: '100%', objectFit: 'cover', opacity: 0.5 }} />
      <div style={{ position: 'absolute', inset: 0,
        background: 'radial-gradient(ellipse at 50% 45%, #33457c40, #0a102ae0 80%)' }} />
      <main style={{ position: 'absolute', inset: chibi ? '10% 8% 34%' : '12% 8% 24%', display: 'flex', flexDirection: 'column',
        justifyContent: 'center', opacity: enter, transform: `translateY(${(1 - enter) * unit * 0.035}px)` }}>
        <div style={panel}>
          {layout.kind === 'repo' && (
            <div style={{ display: 'grid', justifyItems: 'center', gap: unit * 0.032, marginBottom: unit * 0.045 }}>
              <div style={{ width: unit * 0.145, height: unit * 0.145, borderRadius: '50%', display: 'grid',
                placeItems: 'center', background: 'radial-gradient(circle at 35% 25%, white, #a2adc0)',
                boxShadow: '0 0 32px #d3e2ff55', transform: `scale(${logoScale})` }}>
                <svg viewBox="0 0 16 16" width="68%" height="68%" fill="#0d1117" aria-label="GitHub"><path d={githubMark} /></svg>
              </div>
              <strong style={{ fontFamily: 'monospace', fontSize: unit * 0.035, textAlign: 'center',
                overflowWrap: 'anywhere' }}>{layout.repository}</strong>
            </div>
          )}
          <h1 style={{ fontSize: unit * (layout.kind === 'repo' ? 0.067 : 0.055), fontWeight: 900,
            lineHeight: 1.1, margin: 0, overflowWrap: 'anywhere' }}>{layout.heading}</h1>
          {layout.subheading && <p style={{ fontSize: unit * 0.035, lineHeight: 1.35,
            color: '#c4cedf', marginBottom: 0 }}>{layout.subheading}</p>}
          {layout.kind === 'repo' && (layout.language || layout.stars !== undefined || layout.forks !== undefined) && (
            <div style={{ marginTop: unit * 0.035, color: '#ffd479', font: `700 ${unit * 0.029}px monospace`,
              display: 'flex', flexWrap: 'wrap', gap: unit * 0.03 }}>
              {layout.language && <span>{layout.language}</span>}
              {layout.stars !== undefined && <span>★ {layout.stars.toLocaleString('vi-VN')}</span>}
              {layout.forks !== undefined && <span>Fork {layout.forks.toLocaleString('vi-VN')}</span>}
            </div>
          )}
          {layout.kind === 'bullets' && <ul style={{ fontSize: unit * 0.036, lineHeight: 1.35,
            paddingLeft: '1.2em', marginBottom: 0 }}>{layout.items.map((item, index) => (
              <li key={index} style={{ marginBottom: '0.55em', overflowWrap: 'anywhere' }}>{typeof item === 'string' ? item : item.text}</li>
            ))}</ul>}
          {layout.kind === 'workflow' && <div style={{ marginTop: unit * 0.03, display: 'grid', gap: unit * 0.015 }}>
            {layout.steps.map(({ title, detail }, index) => (
              <div key={index} style={{ borderRadius: unit * 0.018, padding: unit * 0.021,
                background: '#26324ce0', borderLeft: `3px solid ${index === 0 ? accent : '#65daab'}`,
                overflowWrap: 'anywhere' }}>
                <strong style={{ fontSize: unit * 0.032 }}>{title}</strong>
                <div style={{ fontSize: unit * 0.026, marginTop: 3, color: '#cad4e6' }}>{detail}</div>
              </div>
            ))}
          </div>}
          {layout.kind === 'code' && <pre style={{ padding: unit * 0.026, marginBottom: 0, borderRadius: unit * 0.02,
            background: '#080e19', color: '#a2f5c8', fontSize: unit * 0.028, lineHeight: 1.6,
            whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{layout.lines.join('\n')}</pre>}
          {layout.kind === 'image' && <Img src={staticFile(assets[layout.assetId])} alt={layout.alt}
            style={{ marginTop: unit * 0.03, width: '100%', maxHeight: unit * 0.58, objectFit: 'contain' }} />}
        </div>
      </main>
      {label && <div style={{ position: 'absolute', left: '8%', bottom: '23%', color: '#f4f7fb',
        padding: '0.35em 0.6em', borderLeft: `3px solid ${accent}`, borderRadius: 5,
        background: '#101928', fontWeight: 700, fontSize: unit * 0.026, maxWidth: '74%', overflowWrap: 'anywhere' }}>{label}</div>}
      <Img src={staticFile(assets[branding.avatarAssetId])} alt=""
        style={{ position: 'absolute', right: '6%', bottom: '5%', width: '14%', aspectRatio: '1',
          borderRadius: '50%', objectFit: 'cover', border: '1px solid #9caad092' }} />
      {chibi && [chibi.neutralAssetId, chibi.pointRightAssetId].map((id, index) => (
        <Img key={id} src={staticFile(assets[id])} alt=""
          style={{ position: 'absolute', left: '38%', width: '24%', height: '16%', bottom: '17%',
            objectFit: 'contain', objectPosition: 'center bottom', opacity: index === Number(pointing) ? 1 : 0,
            filter: `drop-shadow(0 0 ${unit * 0.009}px ${accent})` }} />
      ))}
      {cue && <div style={{ position: 'absolute', bottom: '11%', left: '8%', right: '8%', textAlign: 'center',
        fontSize: unit * 0.033, lineHeight: 1.45, fontWeight: 700, overflowWrap: 'anywhere' }}>
        <span style={{ background: '#141c2eee', padding: '0.25em 0.55em', borderRadius: 9, boxDecorationBreak: 'clone' }}>
          {caption.words.map((word, index) => (
            <React.Fragment key={index}><span style={{ color: index === caption.active ? accent : undefined }}>{word}</span>{' '}</React.Fragment>
          ))}
        </span>
      </div>}
    </AbsoluteFill>
  );
}

function FlowBoard({ flow, step, chibi, assets, style, unit }) {
  const [red, green, blue] = style.background.slice(1).match(/../g).map((value) => parseInt(value, 16));
  const light = red * 0.2126 + green * 0.7152 + blue * 0.0722 > 150;
  const ink = light ? '#172437' : '#f5f8ff';
  const panel = light ? '#fffdf7' : '#111b2a';
  const edge = `color-mix(in srgb, ${ink} 34%, ${panel})`;
  const highlight = `color-mix(in srgb, ${style.accent} 68%, ${ink})`;
  const pointing = step === 2;
  const poses = [chibi.neutralAssetId, chibi.pointRightAssetId];

  return (
    <main style={{ position: 'absolute', inset: '10% 9% 29% 8%', color: ink }}>
      <h1 style={{ fontSize: unit * 0.068, margin: 0, lineHeight: 1.12,
        letterSpacing: '-0.025em', textWrap: 'balance', overflowWrap: 'anywhere' }}>{flow.heading}</h1>
      <div style={{ position: 'absolute', top: '28%', bottom: 0, left: '48%', right: 0, display: 'grid',
        gridTemplateRows: 'repeat(3, minmax(0, 1fr))', gap: unit * 0.024 }}>
        <div aria-hidden style={{ position: 'absolute', top: '10%', bottom: '10%', left: '12%',
          width: unit * 0.003, background: edge }} />
        {flow.steps.map(({ label, title, detail }, index) => {
          const active = index + 1 === step;
          return (
            <div key={index} aria-current={active ? 'step' : undefined}
              style={{ zIndex: 1, boxSizing: 'border-box', display: 'flex', flexDirection: 'column',
                justifyContent: 'center', gap: unit * 0.006, borderRadius: unit * 0.021, padding: unit * 0.024,
                border: `${unit * (active ? 0.005 : 0.002)}px solid ${active ? highlight : edge}`,
                background: active ? `color-mix(in srgb, ${style.accent} 20%, ${panel})` : panel,
                lineHeight: 1.2, overflowWrap: 'anywhere' }}>
              <span style={{ fontWeight: 700, fontSize: unit * 0.021 }}>{label}</span>
              <strong style={{ fontSize: unit * Math.min(0.04, 1.1 / title.length) }}>{title}</strong>
              <span style={{ fontSize: unit * 0.026 }}>{detail}</span>
            </div>
          );
        })}
      </div>
      {poses.map((id, index) => (
        <Img key={id} src={staticFile(assets[id])} alt=""
          style={{ position: 'absolute', left: 0, top: '54%', height: '51%', width: '46%', objectFit: 'contain',
            objectPosition: 'center bottom', opacity: index === Number(pointing) ? 1 : 0,
            filter: `drop-shadow(0 0 ${unit * 0.009}px ${highlight})` }} />
      ))}
      {pointing && (
        <div aria-hidden style={{ position: 'absolute', left: '41%', width: '7%', top: '61%',
          height: unit * 0.003, zIndex: 2, background: highlight, transform: 'rotate(-9deg)',
          transformOrigin: 'right center' }}>
          <div style={{ position: 'absolute', right: 0, top: '50%', width: unit * 0.011, height: unit * 0.011,
            transform: 'translate(50%, -50%)', borderRadius: '50%', background: highlight }} />
        </div>
      )}
    </main>
  );
}

function Slides({ scenes, timing, cues, assets, style, flow, renderer, slideStyle }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const sample = frame * timing.sampleRate / fps;
  // A scene stays visible through its following gap. The first and last cover the intro and outro.
  const next = timing.scenes.findIndex(({ startSample }) => startSample > sample);
  const index = next === -1 ? scenes.length - 1 : Math.max(0, next - 1);
  const { layout } = scenes[index];
  const { startSample, endSample } = timing.scenes[index];
  const progress = Math.max(0, Math.min(1, (sample - startSample) / (endSample - startSample)));
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const unit = Math.min(width, height);
  if (renderer.repoCard) {
    const sceneFrame = frame - Math.floor(timing.scenes[index].startSample * fps / timing.sampleRate);
    return <RepoCard layout={layout} cue={cue} assets={assets} branding={renderer.repoCard} chibi={renderer.chibi}
      style={style} sceneFrame={Math.max(0, sceneFrame)} sample={sample} unit={unit} />;
  }
  const background = slideStyle === 'mixed-a' ? `radial-gradient(ellipse at 85% 8%, ${style.accent}45, ${style.background} 67%)`
    : slideStyle === 'algorithm' ? `repeating-linear-gradient(0deg, transparent 0 37px, #ffffff12 38px 39px), ${style.background}`
      : style.background;
  return (
    <AbsoluteFill style={{ background, color: 'white', fontFamily: 'Be Vietnam Pro',
      padding: unit * 0.085, justifyContent: 'center', overflow: 'hidden' }}>
      {layout.kind === 'flow' ? (
        <FlowBoard flow={flow} step={layout.step} chibi={renderer.chibi} assets={assets} style={style}
          unit={Math.min(width, height * 0.65)} />
      ) : <main style={{ paddingBottom: unit * 0.10 }}>
        <div style={{ width: unit * 0.10, height: unit * 0.01, background: style.accent }} />
        <h1 style={{ fontSize: unit * 0.067, margin: '0.45em 0', overflowWrap: 'anywhere' }}>{layout.heading}</h1>
        {layout.kind === 'title' && layout.subheading && (
          <div style={{ fontSize: unit * 0.038, overflowWrap: 'anywhere' }}>{layout.subheading}</div>
        )}
        {layout.kind === 'bullets' && (
          <ul style={{ fontSize: unit * 0.034, lineHeight: 1.35, paddingLeft: '1.2em', overflowWrap: 'anywhere' }}>
            {layout.items.map((item, i) => <li key={i} style={{ marginBottom: '0.35em' }}>{typeof item === 'string' ? item : item.text}</li>)}
          </ul>
        )}
        <SlideBody layout={layout} assets={assets} unit={unit} style={style} progress={progress} />
        {layout.kind === 'image' && (
          <Img src={staticFile(assets[layout.assetId])} alt={layout.alt}
            style={{ width: '100%', maxHeight: height * 0.42, objectFit: 'contain' }} />
        )}
      </main>}
      {cue && <div style={{ position: 'absolute', bottom: '6%', left: '8%', right: '8%', textAlign: 'center',
        fontSize: unit * 0.037, fontWeight: 700, lineHeight: 1.3,
        maxHeight: layout.kind === 'flow' ? '18%' : '23%', overflow: 'hidden' }}>
        <span style={{ background: '#101419', padding: '0.18em 0.45em',
          boxDecorationBreak: 'clone', overflowWrap: 'anywhere' }}>{cue.text}</span>
      </div>}
    </AbsoluteFill>
  );
}

function Root() {
  return <Composition id="editorial-slides" component={Slides} width={1080} height={1920} fps={30}
    durationInFrames={1} defaultProps={{}}
    calculateMetadata={({ props }) => ({ width: props.renderer.width, height: props.renderer.height,
      fps: props.renderer.fps, durationInFrames: props.timing.totalFrames })} />;
}

registerRoot(Root);
