// Geometry of the Tour presenter (Chibi) in the shared presenter zone
// (src/services/media/presenter-zone.mjs). Coordinates are 1080x1920 frame pixels.

/**
 * Arrow from the presenter's pointing hand to a point inside `box`, the
 * on-screen box of the element it points at. The end sits 15% inside the
 * box edges so it always lands on the element, never on its border.
 */
export function presenterArrow(box, zone) {
  const { chibi } = zone;
  const start = { x: chibi.x + chibi.width * 0.88, y: chibi.y + chibi.height * 0.15 };
  const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
  const end = {
    x: clamp(start.x, box.x + box.width * 0.15, box.x + box.width * 0.85),
    y: clamp(start.y, box.y + box.height * 0.15, box.y + box.height * 0.85),
  };
  return { start, end, length: Math.hypot(end.x - start.x, end.y - start.y), angle: Math.atan2(end.y - start.y, end.x - start.x) };
}

/** Box (page coordinates) seen through a camera transform { scale, tx, ty }. */
export function boxOnScreen(box, { scale, tx, ty }) {
  return { x: tx + box.x * scale, y: ty + box.y * scale, width: box.width * scale, height: box.height * scale };
}
