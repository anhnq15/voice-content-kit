// Shared presenter-zone contract for every renderer (Tour, Slide, Frame, Frame library).
//
// The bottom band y=1536..1920 of the 1080x1920 frame belongs to the presenter:
// the Chibi stands in its left corner and the caption moves to its right. The
// band lines up with `pb-96` of the legacy HTML tiles, CONTENT_BOTTOM_SAFE 420 of
// the legacy slides and the 360px bottom safe zone of frame-html.md. When Chibi
// is on, page content must stay above the band; the Chromium audit in
// runtime/layout-audit.mjs reports anything that does not.
import { CliError } from '../cli-v1.mjs';

const freeze = (value) => {
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return Object.freeze(value);
};

export const PRESENTER_ZONE = freeze({
  band: { y: 1536, height: 384 },
  chibi: { x: 24, y: 1550, width: 240, height: 360 },
  caption: { x: 290, width: 750, maxLines: 2 },
});

/**
 * Top edge of the caption on Frame AI pages without a presenter. Their prompt keeps
 * content above y=1560 (the 360px bottom safe zone), so the caption starts just below it.
 */
export const FRAME_CAPTION_TOP = 1576;

export const LAYOUT_VIOLATION_REASONS = Object.freeze(['overlaps-presenter-band', 'outside-viewport', 'hidden', 'too-small', 'tile-outside-page']);

/** True when `box` ({ x, y, width, height }) reaches into the presenter band. */
export function overlapsPresenterBand(box, zone = PRESENTER_ZONE) {
  return box.height > 0 && box.width > 0 && box.y + box.height > zone.band.y && box.y < zone.band.y + zone.band.height;
}

/** One line per violation, in the form the generation prompt hands back to the AI. */
export function describeViolations(violations) {
  return violations.map(({ id, reason, text }) => `${id}: ${reason}${text ? ` ("${text}")` : ''}`).join('\n');
}

/**
 * The error a generation step raises when a page fails the layout audit. The
 * violations travel in `details.violations` so the caller can ask the AI to
 * repair exactly those elements.
 */
export function layoutViolationError(violations, { page } = {}) {
  const where = page ? ` in ${page}` : '';
  return new CliError('layout_violation', `Page layout has ${violations.length} violation(s)${where}:\n${describeViolations(violations)}`, {
    exitCode: 4, retryable: false, details: { ...(page && { page }), violations },
  });
}
