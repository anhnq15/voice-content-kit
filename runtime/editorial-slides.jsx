import React from 'react';
import { AbsoluteFill, Composition, Img, registerRoot, staticFile, useCurrentFrame, useVideoConfig } from 'remotion';
import '@fontsource/be-vietnam-pro/400.css';
import '@fontsource/be-vietnam-pro/700.css';

function Slides({ scenes, timing, cues, assets, style }) {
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
      <main style={{ paddingBottom: unit * 0.10 }}>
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
      </main>
      {cue && <div style={{ position: 'absolute', bottom: '6%', left: '8%', right: '8%', textAlign: 'center',
        fontSize: unit * 0.037, fontWeight: 700, lineHeight: 1.3, maxHeight: '23%', overflow: 'hidden' }}>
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
