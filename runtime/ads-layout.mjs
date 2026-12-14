// Pure layout, safe-area, theme, contrast and timeline helpers for the offline Ads renderer.

export const ADS_VISUAL_THEMES = Object.freeze({
  glass: {
    key: 'glass',
    background: '#0B0F1A',
    panelColor: 'rgba(14, 20, 34, 0.86)',
    panelSolid: '#0E1422',
    titleColor: '#F8C95B',
    bodyColor: '#F8FAFC',
    accentColor: '#FF6B35',
    borderColor: 'rgba(255, 255, 255, 0.28)',
    borderWidth: 1,
    radiusFactor: 0.028,
    titleUppercase: false,
    scrim: 'linear-gradient(to top, rgba(6, 10, 18, 0.72) 0%, rgba(6, 10, 18, 0.22) 48%, rgba(6, 10, 18, 0.10) 100%)',
  },
  poster: {
    key: 'poster',
    background: '#111111',
    panelColor: 'rgba(17, 17, 17, 0.90)',
    panelSolid: '#111111',
    titleColor: '#FFD60A',
    bodyColor: '#FFFFFF',
    accentColor: '#FF2D2D',
    borderColor: 'rgba(255, 214, 10, 0.45)',
    borderWidth: 2,
    radiusFactor: 0.012,
    titleUppercase: true,
    scrim: 'linear-gradient(to top, rgba(0, 0, 0, 0.64) 0%, rgba(0, 0, 0, 0.18) 46%, rgba(0, 0, 0, 0.06) 100%)',
  },
  minimal: {
    key: 'minimal',
    background: '#F4F1EC',
    panelColor: 'rgba(250, 248, 245, 0.94)',
    panelSolid: '#FAF8F5',
    titleColor: '#1A1A1A',
    bodyColor: '#2E2E2E',
    accentColor: '#0F766E',
    borderColor: 'rgba(26, 26, 26, 0.16)',
    borderWidth: 1,
    radiusFactor: 0.022,
    titleUppercase: false,
    scrim: 'linear-gradient(to top, rgba(244, 241, 236, 0.48) 0%, rgba(244, 241, 236, 0.18) 48%, rgba(244, 241, 236, 0.08) 100%)',
  },
  pop: {
    key: 'pop',
    background: '#1F1633',
    panelColor: '#FFFFFF',
    panelSolid: '#FFFFFF',
    titleColor: '#111111',
    bodyColor: '#222222',
    accentColor: '#FF4D9E',
    borderColor: '#111111',
    borderWidth: 3,
    radiusFactor: 0.022,
    titleUppercase: false,
    scrim: 'linear-gradient(160deg, rgba(255, 111, 216, 0.30), rgba(123, 108, 246, 0.34))',
  },
  neon: {
    key: 'neon',
    background: '#05060A',
    panelColor: 'rgba(8, 10, 16, 0.88)',
    panelSolid: '#080A10',
    titleColor: '#F4F6FB',
    bodyColor: '#DCE3F2',
    accentColor: '#39FF14',
    borderColor: 'rgba(57, 255, 20, 0.55)',
    borderWidth: 2,
    radiusFactor: 0.026,
    titleUppercase: true,
    scrim: 'linear-gradient(to top, rgba(5, 6, 10, 0.86) 0%, rgba(5, 6, 10, 0.32) 50%, rgba(5, 6, 10, 0.18) 100%)',
  },
});

export function adsWindows(scenes, timing) {
  const starts = timing.scenes.map(({ startSample }) => Math.round(startSample * timing.fps / timing.sampleRate));
  const ends = timing.scenes.map(({ endSample }) => Math.round(endSample * timing.fps / timing.sampleRate));
  return scenes.map((scene, index) => {
    const startFrame = index === 0 ? 0 : starts[index];
    const endFrame = starts[index + 1] ?? timing.totalFrames;
    return {
      ...scene,
      index,
      startFrame,
      endFrame,
      durationInFrames: Math.max(1, endFrame - startFrame),
      narrationStartFrame: starts[index],
      narrationEndFrame: ends[index],
    };
  });
}

export function adsSceneAtFrame(frame, windows) {
  const index = windows.findIndex(({ endFrame }) => frame < endFrame);
  const resolvedIndex = index === -1 ? windows.length - 1 : index;
  const scene = windows[resolvedIndex];
  return {
    scene,
    index: resolvedIndex,
    localFrame: Math.max(0, frame - scene.startFrame),
  };
}

export function adsCueAtFrame(frame, timing, cues) {
  if (!Array.isArray(cues) || cues.length === 0) return null;
  const sample = frame * timing.sampleRate / timing.fps;
  return cues.find(({ startSample, endSample }) => startSample <= sample && sample < endSample) ?? null;
}

export function adsSafeArea({ width, height, hasCaptions = true }) {
  const unit = Math.min(width, height);
  const left = Math.round(width * 0.055);
  const right = Math.round(width * 0.065);
  const top = Math.round(height * 0.095);
  const progressTop = Math.round(height * 0.024);
  const progressHeight = Math.max(4, Math.round(height * 0.004));
  const captionBottom = Math.round(height * 0.045);
  const captionMaxHeight = Math.round(height * 0.135);
  const panelBottom = Math.round(height * (hasCaptions ? 0.205 : 0.145));
  const maxPanelHeight = Math.max(1, height - top - panelBottom);
  const contentWidth = Math.max(1, width - left - right);

  return {
    unit,
    left,
    right,
    top,
    progressTop,
    progressHeight,
    captionBottom,
    captionMaxHeight,
    panelBottom,
    maxPanelHeight,
    contentWidth,
    panelTopLimit: top,
    panelBottomY: height - panelBottom,
    captionTopLimit: height - captionBottom - captionMaxHeight,
    captionBottomY: height - captionBottom,
  };
}

export function adsTypography({
  width,
  height,
  visualTemplate = 'glass',
  headingLength = 0,
  bodyLength = 0,
  ctaLength = 0,
}) {
  const unit = Math.min(width, height);
  const titleBase = visualTemplate === 'neon' ? 0.056 : visualTemplate === 'poster' ? 0.054 : 0.050;
  const titleScale = headingLength > 80 ? 0.72 : headingLength > 48 ? 0.84 : 1;
  const bodyScale = bodyLength > 180 ? 0.80 : bodyLength > 110 ? 0.90 : 1;
  const ctaScale = ctaLength > 140 ? 0.72 : ctaLength > 80 ? 0.84 : 1;

  return {
    titleSize: Math.max(12, Math.round(unit * titleBase * titleScale)),
    bodySize: Math.max(10, Math.round(unit * 0.032 * bodyScale)),
    ctaSize: Math.max(10, Math.round(unit * 0.032 * ctaScale)),
    metaSize: Math.max(9, Math.round(unit * 0.024)),
    captionSize: Math.max(10, Math.round(unit * 0.033)),
    padX: Math.max(10, Math.round(unit * 0.032)),
    padY: Math.max(10, Math.round(unit * 0.026)),
    gap: Math.max(5, Math.round(unit * 0.012)),
  };
}

export function adsVisualTheme(visualTemplate = 'glass', palette = {}) {
  const base = ADS_VISUAL_THEMES[visualTemplate] ?? ADS_VISUAL_THEMES.glass;
  const resolved = {
    ...base,
    ...(palette.background && { background: palette.background }),
    ...(palette.titleColor && { titleColor: palette.titleColor }),
    ...(palette.bodyColor && { bodyColor: palette.bodyColor }),
    ...(palette.accentColor && { accentColor: palette.accentColor }),
    ...(palette.panelColor && { panelColor: palette.panelColor }),
  };
  if (palette.panelColor) {
    resolved.panelSolid = solidFromColor(palette.panelColor, base.panelSolid);
  }
  return resolved;
}

export function parseRgb(color) {
  if (typeof color !== 'string') return null;
  const hex = /^#([0-9a-fA-F]{6})$/.exec(color.trim());
  if (hex) {
    const num = parseInt(hex[1], 16);
    return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
  }
  const rgb = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/.exec(color.trim());
  if (rgb) {
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return null;
}

function solidFromColor(color, fallback) {
  const rgb = parseRgb(color);
  if (!rgb) return fallback;
  return '#' + rgb.map((c) => Math.max(0, Math.min(255, c)).toString(16).padStart(2, '0')).join('');
}

export function relativeLuminance(rgb) {
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(fgColor, bgColor) {
  const fg = parseRgb(fgColor);
  const bg = parseRgb(bgColor);
  if (!fg || !bg) return 0;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
