import React from 'react';
import { AbsoluteFill, Composition, Img, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/700.css';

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

function Slides({ scenes, timing, cues, assets, style, flow, renderer }) {
  const frame = useCurrentFrame();
  const { width, height, fps } = useVideoConfig();
  const sample = frame * timing.sampleRate / fps;
  // A scene stays visible through its following gap. The first and last cover the intro and outro.
  const next = timing.scenes.findIndex(({ startSample }) => startSample > sample);
  const index = next === -1 ? scenes.length - 1 : Math.max(0, next - 1);
  const { layout } = scenes[index];
  const cue = cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample);
  const unit = Math.min(width, height);
  return (
    <AbsoluteFill style={{ background: style.background, color: 'white', fontFamily: 'Be Vietnam Pro',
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
            {layout.items.map((item, i) => <li key={i} style={{ marginBottom: '0.35em' }}>{item}</li>)}
          </ul>
        )}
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
