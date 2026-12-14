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
  }
  window.addEventListener('message', async ({ source, data }) => {
    if (source !== parent || data?.type !== 'contentkit.frame.seek') return;
    try {
      await pageReady;
      await fontsReady;
      if (window.__kitError) throw new Error(window.__kitError);
      if ([...document.fonts].some(({ status }) => status === 'error')) {
        throw new Error('Frame library font failed to load');
      }
      if ([...document.images].some((image) => image.getAttribute('src') && !image.naturalWidth)) {
        throw new Error('Frame library image failed to load');
      }
      seek(data.seconds);
      parent.postMessage({ type: 'contentkit.frame.ready', id: data.id, seconds: data.seconds }, '*');
    } catch (error) {
      parent.postMessage({ type: 'contentkit.frame.ready', id: data.id, seconds: data.seconds, error: error.message }, '*');
    }
  });
})();
