// The shared legacy Tour fixture, as the kit's AI phases would return it.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evenSceneSeconds } from './tour-render.mjs';

const visualFixture = fileURLToPath(new URL('../../fixtures/visual/mattpocock-skills/', import.meta.url));

/** The legacy page, repository source and camera answer of the shared fixture, as the kit's AI phases would return them. */
export async function legacyTourFixture() {
  const config = JSON.parse(await readFile(join(visualFixture, 'tour.legacy.json'), 'utf8'));
  const snapshot = JSON.parse(await readFile(join(visualFixture, 'source.json'), 'utf8'));
  // The kit compiles ds.css and Tailwind into the page; the legacy page linked them by relative path.
  const html = (await readFile(join(visualFixture, 'tour.page.html'), 'utf8'))
    .replace(/\s*<script src="[^"]*tailwind-browser\.js"><\/script>/u, '')
    .replace(/\s*<link rel="stylesheet" href="[^"]*ds\.css">/u, '');
  const meta = config.tiktokMetadata;
  // The camera answer in the legacy segment format of camera-prompt.md; tile N is outline tag sN.
  const camera = {
    title: config.title, tiktokTitle: meta.title, tiktokHashtags: meta.hashtags, tiktokDescription: meta.description,
    browserIntro: config.browserIntro, repoLabels: config.repoLabels,
    segments: config.segments.map((segment, index) => ({
      id: segment.id, scene: segment.scene, role: segment.role, motion: segment.motion, narration: segment.narration,
      caption: segment.caption, estSeconds: segment.estSeconds, anchorTag: `s${index + 1}`, zoom: 'fit',
    })),
  };
  return { config, html, camera, snapshot, sceneSeconds: evenSceneSeconds(config.segments.map(({ id }) => id)) };
}
