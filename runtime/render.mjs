import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const [action, bundleDir, inputFile, outputLocation, browserExecutable] = process.argv.slice(2);
if (action === 'bundle') {
  const { bundle } = await import('@remotion/bundler');
  const composition = inputFile ?? 'editorial-slides';
  if (!['editorial-slides', 'html-tour', 'frame', 'ads-video'].includes(composition)) throw new Error('Unknown composition');
  const entryPoint = fileURLToPath(new URL(`./${composition}.jsx`, import.meta.url));
  await bundle({
    entryPoint, outDir: bundleDir, enableCaching: false, publicDir: null,
    webpackOverride(config) {
      for (const rule of config.module.rules) {
        if (rule?.test instanceof RegExp && rule.test.test(entryPoint) && rule.exclude instanceof RegExp) {
          const excluded = rule.exclude;
          // A global npm install puts this first-party JSX under node_modules.
          rule.exclude = (file) => file !== entryPoint && excluded.test(file);
        }
      }
      return config;
    },
  });
} else if (action === 'render') {
  const { makeCancelSignal, selectComposition, renderMedia } = await import('@remotion/renderer');
  const inputProps = JSON.parse(await readFile(inputFile, 'utf8'));
  const options = { serveUrl: bundleDir, inputProps, browserExecutable };
  const { cancelSignal, cancel } = makeCancelSignal();
  process.on('SIGTERM', cancel);
  try {
    const composition = await selectComposition({ ...options, id: inputProps.renderer.composition });
    await renderMedia({ ...options, composition, outputLocation, cancelSignal, codec: 'h264',
      x264Preset: 'veryfast', pixelFormat: 'yuv420p', muted: true, concurrency: 1, logLevel: 'error' });
  } finally {
    process.removeListener('SIGTERM', cancel);
  }
} else {
  throw new Error('Expected bundle or render');
}
