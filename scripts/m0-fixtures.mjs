import assert from 'node:assert/strict';
import { readFile, writeFile, mkdtemp, mkdir, rm, utimes } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('../', import.meta.url));
const baseline = resolve(root, process.env.M0_VIDEO_BASELINE ?? '../create-video-from-md/my-ai-news-video');
const output = resolve(root, process.argv[2] ?? '.scratch/m0');
const fixtures = join(root, 'fixtures/m0');
const read = (path) => readFile(path, 'utf8');
const fixture = (path) => read(join(fixtures, path));
const legacy = (path) => read(join(baseline, path));
const loadLegacy = (path) => import(pathToFileURL(join(baseline, path)).href);
const writeJson = (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');

await mkdir(output, { recursive: true });
const schemaText = await read(join(root, 'src/contracts/slide-plan.v1.schema.json'));
const schema = JSON.parse(schemaText);
const planText = await fixture('slide/plan.json');
const plan = JSON.parse(planText);
const requireLegacy = createRequire(join(baseline, 'package.json'));
const Ajv = requireLegacy('ajv');
const validate = new Ajv().compile(schema);
for (const candidate of [plan, JSON.parse(await fixture('slide/live-plan.json'))]) {
  assert(validate(candidate), JSON.stringify(validate.errors));
  assert.equal(new Set(candidate.scenes.map(({ id }) => id)).size, candidate.scenes.length);
  for (const scene of candidate.scenes.filter(({ layout }) => layout.kind === 'image')) {
    await readFile(join(fixtures, 'slide/assets', scene.layout.assetId + '.png'));
  }
}
assert.equal(validate({ ...plan, schemaVersion: 2 }), false);
assert.equal(validate({ ...plan, scenes: [{ ...plan.scenes[0], layout: { kind: 'other' } }] }), false);
const timing = JSON.parse(await fixture('slide/reference-timing.json'));
assert.deepEqual(timing.scenes.map(({ sceneId }) => sceneId), plan.scenes.map(({ id }) => id));
const samplesPerFrame = timing.sampleRate / timing.fps;
let nextStart = timing.introFrames * samplesPerFrame;
for (const { startSample, endSample } of timing.scenes) {
  assert.equal(startSample, nextStart);
  assert(endSample > startSample && endSample < timing.totalSamples);
  nextStart = endSample + timing.gapFrames * samplesPerFrame;
}
const speechEnd = timing.scenes.at(-1).endSample;
assert.equal(timing.totalFrames, Math.ceil(speechEnd / samplesPerFrame) + timing.outroFrames);
assert.equal(timing.totalSamples, timing.totalFrames * samplesPerFrame);

const source = (await fixture('source.txt')).trim();
const sourceURL = JSON.parse(await fixture('source-url.json')).url;
const input = `Nguồn: ${sourceURL}\n\n${source}`;
const slidePrompt = [
  (await fixture('slide/script-prompt.md')).trim(),
  '## SCHEMA\n' + JSON.stringify(schema),
  '## EXAMPLE\n' + JSON.stringify(plan),
  '## SOURCE\n' + input,
].join('\n\n');
const generator = await legacy('gen-config.mjs');
const viBlock = generator.match(/# OUTPUT LANGUAGE = vi([\s\S]*?)\.join\("\\n"\)/)[0];
const viLines = ['# OUTPUT LANGUAGE = vi', ...Array.from(viBlock.matchAll(/^\s*("(?:[^"\\]|\\.)*"),/gm), ([, line]) => JSON.parse(line))];
const legacySlide = viLines.join('\n') + await legacy('prompts/script-to-slides.md') + '\n\n' + input;
const { framePlanningStats } = await loadLegacy('src/voice/frame-content-plan.mjs');
const pack = JSON.stringify(JSON.parse(await fixture('frame/template.json')), null, 2);
const framePlan = await legacy('prompts/input-to-frames.md') +
  '\n\n## TEMPLATE.JSON\n' + pack +
  '\n\n## AVAILABLE MEDIA ASSETS\n[]' +
  '\n\n## PLANNING STATS\n' + JSON.stringify(framePlanningStats(input), null, 2) +
  '\n\n## INPUT.TXT\n' + input + '\n\nTARGET LANG: vi';
const frameHtml = await legacy('prompts/frame-html.md') +
  '\n\n## TEMPLATE SOURCE\n<!-- FILE: index.html -->\n' + await fixture('frame/index.html') +
  '\n\n## TEMPLATE.JSON\n' + pack +
  '\n\n## VISUAL DIRECTION\n' + JSON.stringify({ role: 'hook', layout: 'hero' }, null, 2) +
  '\n\n## FRAME BRIEF\nGiới thiệu example.com.\n\n## NARRATION\n' + plan.scenes[0].narration;
const prompts = { slidePrompt, legacySlide, framePlan, frameHtml };
for (const [name, prompt] of Object.entries(prompts)) {
  await writeFile(join(output, name + '.txt'), prompt);
}
const sizes = Object.fromEntries(Object.entries(prompts).map(([name, prompt]) =>
  [name, { codePoints: Array.from(prompt).length, bytes: Buffer.byteLength(prompt) }]));
await writeJson(join(output, 'prompt-sizes.json'), sizes);

const now = Date.parse('2026-12-03T06:00:00+07:00');
const videos = [
  { name: 'm0-domain-scheduled-vi.mp4', modifiedAt: now - 4000 },
  { name: 'm0-domain-uncertain-en.mp4', modifiedAt: now - 3000 },
  { name: 'm0-domain-excluded-vi.mp4', modifiedAt: now - 2000 },
  { name: 'm0-domain-new-vi.mp4', modifiedAt: now - 1000 },
];
const temporary = await mkdtemp(join(tmpdir(), 'contentkit-m0-'));
try {
  const { JobStore } = await loadLegacy('src/voice/scheduler/job-store.mjs');
  const { suggestSchedule, SCHEDULE_TIMEZONE } = await loadLegacy('src/voice/scheduler/native-schedule.mjs');
  const { findSchedulerTitleFile, schedulerVideoMetadataLookup, parseSchedulerPublishMetadata } =
    await loadLegacy('src/voice/scheduler-publish-metadata.mjs');
  const store = new JobStore({ root: temporary });
  await store.save(videos.slice(0, 2).map(({ name, modifiedAt }, index) => ({
    id: 'm0-job-' + index,
    videoName: name,
    videoModifiedAt: modifiedAt,
    platform: 'tiktok',
    status: index === 0 ? 'scheduled' : 'uncertain',
    scheduledTime: now + (index === 0 ? 60 : 330) * 60_000,
    nativeSchedule: true,
    createdAt: now,
  })));
  const exclusions = new Map([[videos[2].name, videos[2].modifiedAt]]);
  const excluded = videos.filter(({ name, modifiedAt }) => exclusions.get(name) === modifiedAt).map(({ name }) => name);
  const suggestions = Object.fromEntries(suggestSchedule(
    videos.filter(({ name }) => !excluded.includes(name)), await store.loadForSuggestions(), now));
  const snapshot = { timezone: SCHEDULE_TIMEZONE, suggestions, excluded };
  assert.deepEqual(snapshot, JSON.parse(await fixture('voice-ui/scheduler-suggestions.json')));

  const typePath = join(temporary, 'slides');
  const title = join(typePath, '2026/12/03/m0-domain-new/title.md');
  const legacyTitle = await fixture('slide/title.md');
  await mkdir(dirname(title), { recursive: true });
  await writeFile(title, legacyTitle);
  await utimes(title, new Date(now + 1000), new Date(now + 1000));
  const { slugCandidates: [slug], titleFileNames } = schedulerVideoMetadataLookup(videos[3].name);
  assert.equal(findSchedulerTitleFile({ typePath, slug, titleFileNames, videoModifiedAt: now + 1000 }), title);
  assert.equal(findSchedulerTitleFile({ typePath, slug, titleFileNames, videoModifiedAt: now }), null);
  const metadata = parseSchedulerPublishMetadata(legacyTitle);
  assert.equal(metadata.title, plan.metadata.title);
  assert.equal(metadata.description, plan.metadata.description);
  assert.deepEqual(metadata.hashtags, plan.metadata.hashtags);
} finally {
  await rm(temporary, { recursive: true });
}

console.log(JSON.stringify(sizes, null, 2));
console.log('Slide plan, asset catalog and scheduler fixture passed.');
