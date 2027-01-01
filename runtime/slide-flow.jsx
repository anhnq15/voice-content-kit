// Kit addition to the ported legacy SlideVideo: the three-card flow of
// editorial-chibi-vertical (plan.flow + layout { kind: 'flow', step }). Legacy
// has no such slide; it is drawn here with the theme of the legacy slides so it sits
// with the ported slides (glass cards, Be Vietnam Pro, brand accent, the
// CONTENT_BOTTOM_SAFE band). Each card carries data-slide-el="step-N" so the
// presenter can point at it.
import React from 'react';
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from 'remotion';
import { CONTENT_BOTTOM_SAFE, shadows, useTheme } from './legacy/slide/theme';

export function FlowSlide({ flow, step }) {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const { COLORS, GLASS_STYLE, headingFont, bodyFont, r, border, glow, fadeUp, slideInLeft } = useTheme();
  return (
    <AbsoluteFill style={{ fontFamily: bodyFont, padding: 80, paddingBottom: CONTENT_BOTTOM_SAFE, justifyContent: 'center' }}>
      <div data-slide-el="heading" style={{ ...fadeUp(frame, fps, 0), fontFamily: headingFont, color: COLORS.text, fontWeight: 900, fontSize: 80,
        marginBottom: 80, lineHeight: 1.1, letterSpacing: '-1px' }}>{flow.heading}</div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 32 }}>
        {flow.steps.map(({ label, title, detail }, index) => {
          const active = index + 1 === step;
          const enter = slideInLeft(frame, fps, 0.3 + index * 0.18);
          return (
            <div key={index} data-slide-el={`step-${index + 1}`} aria-current={active ? 'step' : undefined}
              style={{ ...enter, ...GLASS_STYLE, opacity: Number(enter.opacity) * (active ? 1 : 0.6), borderRadius: r(32),
                padding: '30px 40px', display: 'flex', flexDirection: 'column', gap: 8,
                borderLeft: `${border(10)}px solid ${active ? COLORS.accent : COLORS.panelEdge}`,
                boxShadow: active ? shadows(`0 0 40px ${glow(0.35)}`, GLASS_STYLE.boxShadow) : GLASS_STYLE.boxShadow }}>
              <span style={{ color: active ? COLORS.accent : COLORS.dim, fontWeight: 800, fontSize: 28, letterSpacing: 2,
                textTransform: 'uppercase' }}>{label}</span>
              <span style={{ color: COLORS.text, fontWeight: 900, fontSize: 50, lineHeight: 1.15 }}>{title}</span>
              <span style={{ color: COLORS.dim, fontWeight: 500, fontSize: 36, lineHeight: 1.3 }}>{detail}</span>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}
