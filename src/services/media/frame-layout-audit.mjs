// Layout and readability audits for Frame AI pages, ported from legacy
// create-video-from-md/my-ai-news-video (frame-layout-contract.mjs &
// frame-split-readability.mjs) to run directly on the Remotion Chromium page.

const numberOr = (value, fallback) => (Number.isFinite(value) ? value : fallback);

const PRIMARY_LABEL_SELECTORS = [
  '#card-a .choice-label', '#card-b .choice-label',
  '#card-a .choice-title', '#card-b .choice-title',
  '#card-a .choice-subtitle', '#card-b .choice-subtitle',
  '#card-a .metric-value', '#card-b .metric-value',
  '#card-a .metric-qualifier', '#card-b .metric-qualifier',
  '.terminal-cell.a', '.terminal-cell.b',
];

const validatePrimaryLabels = (labels = []) => labels.flatMap((label) => {
  const contentOverflow = numberOr(label.scrollWidth, 0) - numberOr(label.clientWidth, 0);
  const leftOverflow = numberOr(label.containerLeft, label.left) - numberOr(label.left, 0);
  const rightOverflow = numberOr(label.right, 0) - numberOr(label.containerRight, label.right);
  const overflow = Math.max(contentOverflow, leftOverflow, rightOverflow, 0);
  if (overflow <= 0.5) return [];
  return [`primary label '${label.selector}' overflows horizontally by ${overflow.toFixed(2)}px`];
});

export function validateFrameLayoutMeasurements(measurements, contract = {}, { checkPresenter = true } = {}) {
  const errors = [];
  const tolerance = numberOr(contract.equalColumnTolerancePx, 2);
  const sideAWidth = measurements?.sideA?.width;
  const sideBWidth = measurements?.sideB?.width;
  if (!Number.isFinite(sideAWidth) || !Number.isFinite(sideBWidth)) {
    errors.push('A/B layout elements are missing');
  } else {
    const difference = Math.abs(sideAWidth - sideBWidth);
    if (difference > tolerance) {
      errors.push(`A/B columns differ by ${difference.toFixed(2)}px (allowed ${tolerance}px)`);
    }
  }

  if (checkPresenter) {
    const minimumGap = numberOr(contract.minimumVerticalGapPx, 0);
    const explainerBottom = measurements?.explainer?.bottom;
    const presenterTops = (measurements?.presenters ?? [])
      .map((item) => item?.top)
      .filter((top) => Number.isFinite(top) && top > 0);
    if (!Number.isFinite(explainerBottom) || presenterTops.length === 0) {
      errors.push('explainer or presenter layout elements are missing');
    } else {
      const overlap = explainerBottom + minimumGap - Math.min(...presenterTops);
      if (overlap > 0) {
        errors.push(`explainer overlaps presenter region by ${overlap.toFixed(2)}px (minimum gap ${minimumGap}px)`);
      }
    }
  }
  errors.push(...validatePrimaryLabels(measurements?.primaryLabels));
  return errors;
}

export async function auditCompareABLayout(page, contract, { checkPresenter = true } = {}) {
  if (!contract || contract.type !== 'compare-a-b') return [];
  const measurements = await page.evaluate((selectors) => {
    const getRect = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const rect = element.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height };
    };
    const measureLabel = (selector) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      const container = element.closest('.choice-card, .terminal') ?? element.parentElement;
      const rect = element.getBoundingClientRect();
      const containerRect = container?.getBoundingClientRect() ?? rect;
      return {
        selector,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        left: rect.left,
        right: rect.right,
        containerLeft: containerRect.left,
        containerRight: containerRect.right,
      };
    };
    return {
      sideA: getRect(selectors.sideASelector),
      sideB: getRect(selectors.sideBSelector),
      explainer: getRect(selectors.explainerSelector),
      presenters: (selectors.presenterSelectors ?? []).map((selector) => ({
        selector,
        ...(getRect(selector) ?? {}),
      })),
      primaryLabels: selectors.primaryLabels.map(measureLabel).filter(Boolean),
    };
  }, { ...contract, primaryLabels: PRIMARY_LABEL_SELECTORS });
  return validateFrameLayoutMeasurements(measurements, contract, { checkPresenter });
}

const normalizeColor = (value) => {
  const hex = String(value ?? '').trim().toLowerCase();
  if (hex.startsWith('#')) {
    const digits = hex.slice(1);
    return digits.length <= 4
      ? `#${[...digits.slice(0, 3)].map((digit) => digit.repeat(2)).join('')}`
      : `#${digits.slice(0, 6)}`;
  }
  if (/^hsla?\(/iu.test(hex)) return null;
  const parts = hex.match(/[\d.]+/gu)?.map(Number) ?? [];
  if (parts.length < 3) return null;
  return `#${parts.slice(0, 3).map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
};

export function validateSplitFramePalette(html, palette = []) {
  if (!palette.length) return [];
  const allowed = new Set(palette.map(normalizeColor));
  const styles = [...String(html).matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)]
    .map((match) => match[1].replace(/\/\*[\s\S]*?\*\//gu, ''))
    .join('\n');
  const colors = styles.match(/#[\da-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)/giu) ?? [];
  return [...new Set(colors.map(normalizeColor).filter((color) => !allowed.has(color)))]
    .map((color) => `template palette violation: ${color ?? 'unsupported CSS color'}`);
}

async function measureSplitAt(page, contract, timeMs) {
  return page.evaluate(async ({ seamY, clearancePx, palette, timeMs }) => {
    for (const timeline of Object.values(window.__timelines ?? {})) {
      timeline?.pause?.(timeMs / 1000);
    }
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = timeMs;
    }
    await new Promise((resolve) => requestAnimationFrame(resolve));

    const parseColor = (value) => {
      const parts = String(value ?? '').match(/[\d.]+/gu)?.map(Number) ?? [];
      return parts.length >= 3 ? [parts[0], parts[1], parts[2], parts[3] ?? 1] : [0, 0, 0, 0];
    };
    const colorHex = (color) => `#${color.slice(0, 3)
      .map((part) => Math.round(part).toString(16).padStart(2, '0')).join('')}`;
    const blend = (front, back) => front.slice(0, 3).map((part, index) =>
      part * front[3] + back[index] * (1 - front[3]));
    const luminance = (rgb) => rgb.map((part) => {
      const channel = part / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index], 0);
    const contrast = (a, b) => {
      const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (values[0] + 0.05) / (values[1] + 0.05);
    };
    const backgroundAt = (x, y) => {
      const stack = document.elementsFromPoint(x, y);
      let color = [255, 255, 255];
      let paintedBy = null;
      for (const element of stack.reverse()) {
        const layer = parseColor(getComputedStyle(element).backgroundColor);
        if (layer[3] > 0) {
          color = blend(layer, color);
          paintedBy = element;
        }
      }
      return { color, paintedBy };
    };
    const visibleOpacity = (element) => {
      let opacity = 1;
      for (let node = element; node instanceof Element; node = node.parentElement) {
        const style = getComputedStyle(node);
        if (style.display === 'none' || style.visibility === 'hidden') return 0;
        opacity *= Number(style.opacity);
      }
      return opacity;
    };
    const errors = [];
    if (timeMs === 4500) {
      const allowed = new Set(palette);
      for (const element of document.querySelectorAll('body,body *')) {
        const style = getComputedStyle(element);
        const background = parseColor(style.backgroundColor);
        if (background[3] > 0 && !allowed.has(colorHex(background))) {
          errors.push(`template palette violation: ${colorHex(background)}`);
        }
      }
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node.parentElement;
      const label = node.textContent.trim();
      const opacity = visibleOpacity(element);
      if (!label || opacity < 0.1 || element.closest('script,style,svg')) continue;
      const style = getComputedStyle(element);
      const foreground = parseColor(style.color);
      if (timeMs === 4500 && !palette.includes(colorHex(foreground))) {
        errors.push(`template palette violation: ${colorHex(foreground)}`);
      }
      foreground[3] *= opacity;
      const fontSize = Number.parseFloat(style.fontSize);
      const weight = Number.parseInt(style.fontWeight, 10) || 400;
      const threshold = fontSize >= 24 || (fontSize >= 18.66 && weight >= 700) ? 3 : 4.5;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width < 1 || rect.height < 1) continue;
        const x = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
        const ys = [rect.top + 2, rect.top + rect.height / 2, rect.bottom - 2];
        for (const y of ys) {
          if (y < 0 || y >= window.innerHeight) continue;
          const { color, paintedBy } = backgroundAt(x, y);
          const text = blend(foreground, color);
          const ratio = contrast(text, color);
          if ((timeMs === 4500 || opacity >= 0.95) && ratio < threshold) {
            errors.push(`'${label}' contrast ${ratio.toFixed(2)}:1 at y=${Math.round(y)} (needs ${threshold}:1, t=${timeMs}ms)`);
            break;
          }
          const panelRect = paintedBy?.getBoundingClientRect();
          const panelBacked = panelRect && panelRect.width >= window.innerWidth * 0.8
            && panelRect.height >= seamY * 0.8;
          if (panelBacked && rect.top < seamY + clearancePx && rect.bottom > seamY - clearancePx) {
            errors.push(`'${label}' seam clearance under ${clearancePx}px (top=${Math.round(rect.top)}, bottom=${Math.round(rect.bottom)}, t=${timeMs}ms)`);
            break;
          }
        }
      }
    }
    return errors;
  }, { seamY: contract.seamY, clearancePx: contract.clearancePx, palette: contract.palette, timeMs });
}

export async function auditSplitPanelReadability(page, rawHtml, contract) {
  if (!contract || contract.type !== 'split-panel-readability') return [];
  const errors = validateSplitFramePalette(rawHtml, contract.palette);
  if (String(rawHtml).includes('gsap.') && !(await page.evaluate(() => Object.keys(window.__timelines ?? {}).length > 0))) {
    errors.push('GSAP timeline missing during readability audit');
  }
  for (const timeMs of [500, 1100, 1600, 3000, 4500]) {
    errors.push(...await measureSplitAt(page, contract, timeMs));
  }
  return [...new Set(errors)];
}
