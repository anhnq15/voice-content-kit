// The presenter (Chibi) of the shared presenter zone, drawn the same way by the
// generated Tour (runtime/legacy-tour.jsx, runtime/html-tour.jsx) and the slides
// (runtime/editorial-slides.jsx). `highlight` is the on-screen box of the element
// it points at; without one the pose falls back to neutral and no arrow is drawn.
import React from 'react';
import { AbsoluteFill, Img, staticFile } from 'remotion';
import { presenterArrow } from './tour-presenter.mjs';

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
