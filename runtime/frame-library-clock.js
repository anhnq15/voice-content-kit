(() => {
  const group = [...document.querySelectorAll('[data-kit-composition]')];
  const durations = new Map(
    [...document.querySelectorAll('[data-composition-id]')].map((element) => [
      element.dataset.compositionId,
      Number(element.dataset.duration),
    ]),
  );
  const ranges = new Map(group.map((element) => [element.dataset.compositionId, {
    element,
    start: Number(element.dataset.start ?? 0),
    duration: Number(element.dataset.duration),
  }]));
  const fontsReady = document.fonts.ready;
  const pageReady = document.readyState === 'complete' ? Promise.resolve() : new Promise((done) => {
    window.addEventListener('load', done, { once: true });
  });
  let animations;
  function seek(seconds) {
    if (!animations) {
      animations = document.getAnimations();
      for (const animation of animations) animation.pause();
    }
    for (const animation of animations) animation.currentTime = seconds * 1000;
    for (const { element, start, duration } of ranges.values()) {
      element.style.visibility = seconds >= start && seconds < start + duration ? '' : 'hidden';
    }
    for (const [id, timeline] of Object.entries(window.__timelines)) {
      const start = ranges.get(id)?.start ?? 0;
      const limit = durations.get(id) || timeline.duration();
      timeline.pause();
      timeline.totalTime(Math.max(0, Math.min(seconds - start, limit)), false);
    }
    window.gsap.ticker.sleep();
    return seekVideos(seconds);
  }
  // A-roll clips follow the page clock from their own data-start, like the Hyperframes runtime.
  function seekVideos(seconds) {
    return Promise.all([...document.querySelectorAll('video[src]')].map((video) => {
      video.pause();
      const start = Number(video.dataset.start ?? 0);
      const end = Number.isFinite(video.duration) ? Math.max(0, video.duration - 0.001) : Infinity;
      const target = Math.max(0, Math.min(seconds - start, end));
      if (Math.abs(video.currentTime - target) < 0.0005 && !video.seeking) return undefined;
      return new Promise((done) => {
        video.addEventListener('seeked', done, { once: true });
        video.addEventListener('error', done, { once: true });
        video.currentTime = target;
      });
    }));
  }
  function mediaReady() {
    const videos = [...document.querySelectorAll('video')];
    return Promise.all([
      ...videos.filter((video) => video.getAttribute('src') && video.readyState < 2).map((video) => new Promise((done, fail) => {
        video.addEventListener('loadeddata', done, { once: true });
        video.addEventListener('error', () => fail(new Error('Frame library A-roll clip failed to load')), { once: true });
      })),
      ...videos.filter((video) => video.poster).map((video) => {
        const poster = new Image();
        poster.src = video.poster;
        return poster.decode().catch(() => { throw new Error('Frame library A-roll poster failed to load'); });
      }),
    ]);
  }
  // Boxes (page pixels) of every visible element with an id, for the presenter pointer.
  function measure() {
    const boxes = {};
    for (const element of document.querySelectorAll('[id]')) {
      const visible = typeof element.checkVisibility === 'function'
        ? element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
      const rect = element.getBoundingClientRect();
      if (visible && rect.width > 0 && rect.height > 0) {
        boxes[element.id] = { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
      }
    }
    return boxes;
  }
  async function ready() {
    await pageReady;
    await fontsReady;
    await mediaReady();
    if (window.__kitError) throw new Error(window.__kitError);
    if ([...document.fonts].some(({ status }) => status === 'error')) {
      throw new Error('Frame library font failed to load');
    }
    if ([...document.images].some((image) => image.getAttribute('src') && !image.naturalWidth)) {
      throw new Error('Frame library image failed to load');
    }
  }

  let playing = 0;
  const duration = window.__kitGallery;
  if (duration) ready().then(() => seek(duration * 0.42)).catch(() => {
    document.body.textContent = 'Không tải được bản xem trước.';
  });
  window.addEventListener('message', async ({ source, data }) => {
    if (source !== parent) return;
    if (duration && data?.type === 'contentkit.gallery.play') {
      cancelAnimationFrame(playing);
      try {
        await ready();
      } catch {
        return;
      }
      if (!data.enabled) {
        seek(duration * 0.42);
        return;
      }
      const start = performance.now();
      function play(now) {
        seek(((now - start) / 1000) % duration);
        playing = requestAnimationFrame(play);
      }
      playing = requestAnimationFrame(play);
      return;
    }
    if (data?.type !== 'contentkit.frame.seek') return;
    try {
      await ready();
      await seek(data.seconds);
      parent.postMessage({ type: 'contentkit.frame.ready', id: data.id, seconds: data.seconds,
        ...(data.measure && { boxes: measure() }) }, '*');
    } catch (error) {
      parent.postMessage({ type: 'contentkit.frame.ready', id: data.id, seconds: data.seconds, error: error.message }, '*');
    }
  });
})();
