// Where the logo of a brand profile goes. Pure rules in design pixels of a 1080 px wide frame:
// no file and no browser access. Frame templates bring their own obstacles (overlay-layout.mjs);
// the caption and Chibi boxes of Slide and Tour are kept here, and tests/v34-brand-profile.test.mjs
// compares them with the rendered page.
import { PRESENTER_ZONE } from './presenter-zone.mjs';

export const LOGO_SIZE = 180;
const FRAME_WIDTH = 1080;
const FRAME_HEIGHT = 1920;
const LOGO_X = 840;
/** Today's corner: 60 px from the right and the bottom edge. */
export const logoCorner = (height = FRAME_HEIGHT) => ({ x: LOGO_X, y: height - 60 - LOGO_SIZE });

// Boxes that only touch do not overlap.
export const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/**
 * The first free place for a 180 px logo: today's corner, 8 px below the caption, 16 px above it, then
 * below the tag rail of Slide and Tour. `obstacles[0]` is the caption box. `contentBottom` is where the
 * page content ends, or null when that is unknown.
 */
export function placeLogo(obstacles, { contentBottom = null, height = FRAME_HEIGHT } = {}) {
  const [caption] = obstacles;
  const places = [logoCorner(height).y, caption.y + caption.height + 8, caption.y - 16 - LOGO_SIZE, 84]
    .filter((y) => y >= 0 && y <= height - LOGO_SIZE);
  const y = places.find((top) => !obstacles.some((box) => overlaps({ x: LOGO_X, y: top, width: LOGO_SIZE, height: LOGO_SIZE }, box)))
    ?? places.at(-1);
  return { x: LOGO_X, y, ...(contentBottom !== null && y < contentBottom && { warning: 'logo_over_content' }) };
}

// Two lines fit in 133 px; long words can take more, and only the place above the caption depends on it.
const SLIDE_CAPTION_HEIGHT = 240;
/** The caption box and the Chibi box of Slide and Tour. `height` is the frame height at 1080 px width. */
export function captionObstacles({ composition, generatedTour = false, chibi = false, height = FRAME_HEIGHT }) {
  const box = (x, bottom, width, boxHeight) => ({ x, y: bottom - boxHeight, width, height: boxHeight });
  if (composition === 'editorial-slides') {
    return chibi
      ? [box(232, 1560, 688, SLIDE_CAPTION_HEIGHT), { x: 64, y: 1344, width: 144, height: 216 }]
      : [box(160, 1560, 760, SLIDE_CAPTION_HEIGHT)];
  }
  if (generatedTour) {
    return chibi
      ? [box(PRESENTER_ZONE.caption.x, 1700, PRESENTER_ZONE.caption.width, SLIDE_CAPTION_HEIGHT), { ...PRESENTER_ZONE.chibi }]
      : [box(0, 1700, FRAME_WIDTH, SLIDE_CAPTION_HEIGHT)];
  }
  // StaticTour (html-tour-chibi): the caption ends 18.5% above the bottom edge and is at most 82% wide.
  return [box(97, Math.round(height * 0.815), 886, 133), ...(chibi ? [{ ...PRESENTER_ZONE.chibi }] : [])];
}
