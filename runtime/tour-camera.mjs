// Camera and shutter conventions from the legacy HTML Tour baseline 87f26b2.

// Legacy HtmlTour (focus-math.ts): hard cut between tiles, no pan, a full tile
// in frame and an 800 ms shutter at each boundary.
export const TOUR_CAMERA_DEFAULTS = Object.freeze({ panFrames: 0, fitPadding: 0, transitionMs: 800 });

export function tourWindows(scenes, timing) {
  const starts = timing.scenes.map(({ startSample }) => Math.round(startSample * timing.fps / timing.sampleRate));
  return scenes.map((scene, index) => ({
    ...scene,
    startFrame: starts[index],
    endFrame: starts[index + 1] ?? timing.totalFrames,
  }));
}

export function tourPresenterArea({ width, height }) {
  const left = Math.round(width * 0.27);
  const top = Math.round(height * 0.09);
  return {
    left, top, width: width - left - Math.round(width * 0.05),
    height: height - top - Math.round(height * 0.22),
  };
}

export function tourCameraAtFrame(frame, windows, camera, output) {
  const scene = windows.find(({ endFrame }) => frame < endFrame) ?? windows.at(-1);
  const { id, viewport, focus, startFrame, endFrame, motion } = scene;
  const centerX = focus.x + focus.width / 2;
  const centerY = focus.y + focus.height / 2;
  const fitViewport = output.contain ? Math.min : Math.max;
  const viewportScale = fitViewport(output.width / viewport.width, output.height / viewport.height);
  const padding = camera.padding ?? TOUR_CAMERA_DEFAULTS.fitPadding;
  const fit = Math.min((output.width - 2 * padding) / focus.width,
    (output.height - 2 * padding) / focus.height, 2.5);
  let scale = Math.max(viewportScale, fit);
  const clamp = (position, remainder) => remainder > 0 ? remainder / 2 : Math.max(remainder, Math.min(0, position));
  const clampX = (x, zoom) => clamp(x, output.width - viewport.width * zoom);
  const clampY = (y, zoom) => clamp(y, output.height - viewport.height * zoom);
  let x = clampX(output.width / 2 - centerX * scale, scale);
  let y = clampY(output.height / 2 - centerY * scale, scale);
  if (camera.kenBurns && motion !== 'still') {
    const position = Math.max(0, Math.min(1, (frame - startFrame) / Math.max(1, endFrame - startFrame)));
    const intensity = { subtle: 0.65, dynamic: 1.35 }[motion] ?? 1;
    const amount = position * position * (3 - 2 * position) * intensity;
    let hash = 0;
    for (const char of id) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) | 0;
    const [dx, dy] = [[-1, 0], [1, 0], [0, -1], [0, 1]][Math.abs(hash) % 4];
    const zoom = scale * (1 + 0.04 * amount);
    x = clampX(x + centerX * (scale - zoom) + dx * 24 * amount, zoom);
    y = clampY(y + centerY * (scale - zoom) + dy * 24 * amount, zoom);
    scale = zoom;
  }
  const previous = windows[windows.indexOf(scene) - 1];
  const panFrames = camera.panFrames ?? TOUR_CAMERA_DEFAULTS.panFrames;
  if (panFrames && previous?.page === scene.page && frame - startFrame < panFrames) {
    const origin = tourCameraAtFrame(previous.endFrame - 1, [previous], { ...camera, panFrames: 0 }, output);
    const progress = Math.max(0, (frame - startFrame) / panFrames);
    const eased = progress * progress * (3 - 2 * progress);
    scale = origin.scale + (scale - origin.scale) * eased;
    x = origin.x + (x - origin.x) * eased;
    y = origin.y + (y - origin.y) * eased;
  }
  return { scene, scale, x, y };
}

export function tourHighlightAtShot(shot, box, area) {
  const left = Math.max(0, shot.x + box.x * shot.scale);
  const top = Math.max(0, shot.y + box.y * shot.scale);
  const right = Math.min(area.width, shot.x + (box.x + box.width) * shot.scale);
  const bottom = Math.min(area.height, shot.y + (box.y + box.height) * shot.scale);
  if (left >= right || top >= bottom) return null;
  return { left: area.left + left, top: area.top + top, width: right - left, height: bottom - top };
}

export function tourShutterAtFrame(frame, windows, transitionMs = TOUR_CAMERA_DEFAULTS.transitionMs, fps) {
  const frames = Math.round(transitionMs * fps / 1000);
  if (frames === 0) return 0;
  for (let index = 0; index < windows.length - 1; index += 1) {
    const { group, endFrame } = windows[index];
    const sameGroup = group !== undefined && group === windows[index + 1].group;
    const span = Math.max(1, Math.round(frames * (sameGroup ? 0.5 : 1)));
    const progress = (frame - endFrame) / span + 0.5;
    if (progress >= 0 && progress <= 1) return Math.sin(progress * Math.PI) * (sameGroup ? 0.4 : 1);
  }
  return 0;
}
