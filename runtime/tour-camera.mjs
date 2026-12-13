// Camera and shutter conventions from the legacy HTML Tour baseline 87f26b2.
export function tourWindows(scenes, timing) {
  const starts = timing.scenes.map(({ startSample }) => Math.round(startSample * timing.fps / timing.sampleRate));
  return scenes.map((scene, index) => ({
    ...scene,
    startFrame: starts[index],
    endFrame: starts[index + 1] ?? timing.totalFrames,
  }));
}

export function tourCameraAtFrame(frame, windows, camera, output) {
  const scene = windows.find(({ endFrame }) => frame < endFrame) ?? windows.at(-1);
  const { id, viewport, focus, startFrame, endFrame, motion } = scene;
  const centerX = focus.x + focus.width / 2;
  const centerY = focus.y + focus.height / 2;
  const cover = Math.max(output.width / viewport.width, output.height / viewport.height);
  const fit = Math.min((output.width - 2 * camera.padding) / focus.width,
    (output.height - 2 * camera.padding) / focus.height, 2.5);
  let scale = Math.max(cover, fit);
  const clampX = (x, zoom) => Math.max(output.width - viewport.width * zoom, Math.min(0, x));
  const clampY = (y, zoom) => Math.max(output.height - viewport.height * zoom, Math.min(0, y));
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
  return { scene, scale, x, y };
}

export function tourShutterAtFrame(frame, windows, transitionMs, fps) {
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
