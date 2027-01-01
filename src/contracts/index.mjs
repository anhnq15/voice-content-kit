import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import { slideLayouts } from './slide-styles.mjs';
import Ajv2020 from 'ajv/dist/2020.js';

const ajv = new Ajv({ allErrors: true, strictRequired: false });
const ajv2020 = new Ajv2020({ allErrors: true, strictRequired: false });
ajv2020.addFormat('date-time', {
  type: 'string',
  validate: (value) => (
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/.test(value)
    && !Number.isNaN(Date.parse(value))
  ),
});
ajv2020.addFormat('uri', {
  type: 'string',
  validate: (value) => {
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  },
});

const schemas = new Map();
for (const [key, file] of [
  ['slide-plan/v1', './slide-plan.v1.schema.json'],
  ['tour-plan/v1', './tour-plan.v1.schema.json'],
  ['frame-plan/v1', './frame-plan.v1.schema.json'],
  ['ads-plan/v1', './ads-plan.v1.schema.json'],
  ['content/v1', './content.v1.schema.json'],
  ['ai-account-policy/v1', './ai-account-policy.v1.schema.json'],
  ['config/v1', './config.v1.schema.json'],
  ['video-settings/v1', './video-settings.v1.schema.json'],
  ['visual-style/v1', './visual-style.v1.schema.json'],
  ['template/v1', './template.v1.schema.json'],
  ['request/v1', './request.v1.schema.json'],
  ['event/v1', './event.v1.schema.json'],
  ['run/v1', './run.v1.schema.json'],
  ['run/v2', './run.v2.schema.json'],
  ['command-result/v1', './command-result.v1.schema.json'],
]) {
  const schema = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  schemas.set(key, schema);
  ajv.addSchema(schema, key);
}

for (const [key, file] of [
  ['artifact-manifest/v1', './artifact-manifest.v1.schema.json'],
  ['publish-meta/v1', './publish-meta.v1.schema.json'],
  ['handoff-receipt/v1', './handoff-receipt.v1.schema.json'],
  ['trend-config/v1', './trend-config.v1.schema.json'],
  ['trend-evidence/v1', './trend-evidence.v1.schema.json'],
  ['trend-overrides/v1', './trend-overrides.v1.schema.json'],
  ['trend-report/v1', './trend-report.v1.schema.json'],
  ['topic-performance/v1', './topic-performance.v1.schema.json'],
  ['series-plan/v1', './series-plan.v1.schema.json'],
  ['editorial-guidance/v1', './editorial-guidance.v1.schema.json'],
]) {
  const schema = JSON.parse(readFileSync(new URL(file, import.meta.url), 'utf8'));
  schemas.set(key, schema);
  ajv2020.addSchema(schema, key);
}

export function validate(name, value, location = name) {
  const check = ajv.getSchema(name) ?? ajv2020.getSchema(name);
  if (!check) throw new Error(`Unknown schema ${name}`);
  if (!check(value)) {
    const errors = check.errors.map(({ instancePath, params, message }) => {
      const property = params.missingProperty ?? params.additionalProperty;
      return `${location}${instancePath}${property ? '/' + property : ''} ${message}`;
    });
    throw Object.assign(new Error(errors.join('; ')), { issues: check.errors });
  }
  return value;
}

/**
 * Optional fields slide-plan/v1 holds for plans written in the legacy slide
 * format (generation reads those through src/services/legacy-slides.mjs). The
 * kit's own slide prompt keeps its shorter schema without them.
 */
const LEGACY_SLIDE_FIELDS = {
  scene: ['role', 'motion', 'theme', 'focusText', 'sourceRef'],
  title: ['eyebrow', 'badge', 'badges', 'command', 'stat'],
  repo: ['eyebrow', 'badge', 'badges', 'command', 'stat'],
  image: ['fit', 'motion'],
};

function pruneLegacySlideFields(prompt) {
  const scene = prompt.properties.scenes.items.properties;
  for (const key of LEGACY_SLIDE_FIELDS.scene) delete scene[key];
  pruneLegacyDefinitions(prompt.definitions);
}

function pruneLegacyDefinitions(definitions) {
  for (const kind of ['title', 'repo', 'image']) {
    for (const key of LEGACY_SLIDE_FIELDS[kind]) delete definitions[kind]?.properties[key];
  }
  if (definitions.bullets) definitions.bullets.properties.items.items = { $ref: '#/definitions/shortText' };
  if (definitions.quiz) definitions.quiz.properties.options.items = { $ref: '#/definitions/shortText' };
  if (definitions.workflow) {
    delete definitions.workflow.properties.edges;
    for (const key of ['id', 'status']) delete definitions.workflow.properties.steps.items.properties[key];
  }
  if (definitions.timeline) delete definitions.timeline.properties.items.items.properties.emoji;
  return definitions;
}

/**
 * `contentPoints`, `pointIds` and the Tour and Frame `role` are asked for only when the length of the
 * video follows its source. Every other prompt keeps the schema it had without them.
 */
function applyContentFields(prompt, name, content) {
  const scene = prompt.properties.scenes?.items.properties;
  if (!prompt.properties.contentPoints || !scene) return;
  const slide = schemas.get('slide-plan/v1').properties;
  if (content) {
    prompt.properties.contentPoints = structuredClone(slide.contentPoints);
    prompt.required.push('contentPoints');
    scene.pointIds = structuredClone(slide.scenes.items.properties.pointIds);
    scene.role = structuredClone(slide.scenes.items.properties.role);
    prompt.properties.scenes.items.required.push('role');
  } else {
    delete prompt.properties.contentPoints;
    delete scene.pointIds;
    if (name !== 'slide-plan/v1') delete scene.role;
  }
}

export function promptSchema(name, { chibi = false, presenter = false, frameLibrary = false, repoCard = false, trendingFrame = false, slideStyle, trending = false, assets = true, generatedTour = false, content = false } = {}) {
  const schema = schemas.get(name);
  if (name === 'slide-plan/v1') {
    const prompt = structuredClone(schema);
    const kinds = chibi ? ['title', 'bullets', 'image', 'flowLayout']
      : slideStyle ? [...slideLayouts[slideStyle]]
      : repoCard ? ['title', 'bullets', 'image', 'repo', 'workflow', 'code'] : ['title', 'bullets', 'image'];
    if (trending && !kinds.includes('repo')) kinds.push('repo');
    if (!assets && kinds.includes('image')) kinds.splice(kinds.indexOf('image'), 1);
    if (chibi) prompt.required.push('flow');
    else delete prompt.properties.flow;
    // The hero skin, caption switch and browser intro come from the template and the source.
    for (const key of ['hero', 'captions', 'browserIntro']) delete prompt.properties[key];
    pruneLegacySlideFields(prompt);
    applyContentFields(prompt, name, content);
    // The presenter cue of a scene exists only when the template draws Chibi.
    if (!presenter) delete prompt.properties.scenes.items.properties.chibi;
    const definitions = new Set(['id', 'text', 'shortText', ...kinds, ...(chibi ? ['flow'] : [])]);
    const layout = prompt.properties.scenes.items.properties.layout;
    layout.oneOf = layout.oneOf.filter(({ $ref }) => kinds.includes($ref.split('/').at(-1)));
    for (const key of Object.keys(prompt.definitions)) {
      if (!definitions.has(key)) delete prompt.definitions[key];
    }
    return prompt;
  }
  if (!['content/v1', 'tour-plan/v1', 'frame-plan/v1', 'ads-plan/v1'].includes(name)) return schema;
  const slide = schemas.get('slide-plan/v1');
  const definitions = ['id', 'shortText', 'text'];
  if (name === 'content/v1') definitions.push('title', 'bullets', 'image');
  const prompt = structuredClone(schema);
  applyContentFields(prompt, name, content);
  if (name === 'tour-plan/v1' && !chibi) {
    delete prompt.properties.scenes.items.properties.chibi;
    if (!generatedTour) delete prompt.definitions.box;
  }
  if (name === 'tour-plan/v1' && generatedTour) {
    const scene = prompt.properties.scenes.items;
    scene.required = scene.required.filter((key) => key !== 'page' && key !== 'viewport');
    delete scene.properties.page;
    delete scene.properties.viewport;
    delete scene.properties.tileId;
    // The Tour intro and repository labels come from the source, not from the AI camera answer.
    delete prompt.properties.browserIntro;
    delete prompt.properties.repoLabels;
    scene.properties.focus = { type: 'object', additionalProperties: false, required: ['selector'],
      properties: { selector: { type: 'string' } } };
    delete prompt.properties.camera.properties.theme;
  }
  if (name === 'frame-plan/v1') {
    const scene = prompt.properties.scenes.items;
    if (!frameLibrary) delete scene.properties.data;
    if (trendingFrame) {
      for (const key of ['repo', 'workflow', 'code', 'bullets', 'title']) definitions.push(key);
      scene.properties.layout.oneOf = scene.properties.layout.oneOf.map(({ $ref }) => ({ $ref: $ref.replace(slide.$id, '') }));
      scene.required.push('layout');
      for (const key of ['audio', 'branding', 'outro', 'captions']) delete prompt.properties[key];
      for (const key of ['caption', 'captions', 'overlay', 'transition', 'sfx']) delete scene.properties[key];
    } else {
      delete scene.properties.layout;
    }
    if (chibi) {
      if (!prompt.properties.scenes.items.required.includes('chibi')) {
        prompt.properties.scenes.items.required.push('chibi');
      }
    } else {
      delete prompt.properties.scenes.items.properties.chibi;
      delete prompt.definitions.chibiPose;
      delete prompt.definitions.chibiHighlight;
    }
  }
  const mergedDefinitions = {
    ...(prompt.definitions ?? {}),
    ...pruneLegacyDefinitions(Object.fromEntries(definitions.map((key) => [key, structuredClone(slide.definitions[key])]))),
    ...(chibi && name === 'tour-plan/v1' && { box: prompt.definitions.box }),
  };
  return {
    ...prompt,
    properties: { ...prompt.properties, metadata: slide.properties.metadata,
      ...(['tour-plan/v1', 'frame-plan/v1', 'ads-plan/v1'].includes(name) && { narration: slide.properties.narration }) },
    definitions: mergedDefinitions,
  };
}

/** Workflow step ids (default step-N) are unique and every edge joins two of them. */
export function workflowStepIds(layout) {
  return layout.steps.map((step, index) => step.id ?? `step-${index + 1}`);
}

function workflowEdgesValid(layout) {
  const ids = workflowStepIds(layout);
  return new Set(ids).size === ids.length && (layout.edges ?? []).every(({ from, to }) => ids.includes(from) && ids.includes(to));
}

export function validatePlan(name, plan, assetIds, location) {
  validate(name, plan, location);
  const ids = new Set();
  const flowScenes = [];
  for (const [index, scene] of (plan.scenes ?? []).entries()) {
    if (ids.has(scene.id)) throw new Error(`${location}/scenes/${index}/id is duplicated`);
    ids.add(scene.id);
    if ((name === 'tour-plan/v1' || name === 'frame-plan/v1') && !assetIds.has(scene.page)) {
      throw new Error(`${location}/scenes/${index}/page is absent from template assets`);
    }
    if (scene.layout?.kind === 'image' && !assetIds.has(scene.layout.assetId)) {
      throw new Error(`${location}/scenes/${index}/layout/assetId is absent from template assets`);
    }
    const layout = scene.layout;
    if (name === 'slide-plan/v1' && layout?.kind === 'logos'
      && layout.items.some(({ assetId }) => assetId && !assetIds.has(assetId))) {
      throw new Error(`${location}/scenes/${index}/layout/items names an absent asset`);
    }
    if (name === 'slide-plan/v1' && [
      layout?.kind === 'quiz' && layout.answer > layout.options.length,
      layout?.kind === 'code' && layout.highlight?.some((line) => line > layout.lines.length),
      layout?.kind === 'terminal' && layout.highlight > 1 + (layout.output?.length ?? 0),
      layout?.kind === 'stickman' && layout.prop === 'panel' && ![layout.panelKind, layout.panelTitle, layout.panelLines].every(Boolean),
      layout?.kind === 'workflow' && !workflowEdgesValid(layout),
      layout?.kind === 'chart' && layout.chart === 'donut'
        && (layout.items.some(({ value }) => value < 0) || !layout.items.some(({ value }) => value > 0)),
    ].some(Boolean)) throw new Error(`${location}/scenes/${index}/layout contains invalid references or chart values`);
    if (name === 'ads-plan/v1') {
      const singleAssetId = scene.data?.imageAssetId;
      if (singleAssetId !== undefined && !assetIds.has(singleAssetId)) {
        throw new Error(`${location}/scenes/${index}/data/imageAssetId is absent from template assets`);
      }
      if (Array.isArray(scene.data?.imageAssetIds)) {
        for (const [assetIndex, assetId] of scene.data.imageAssetIds.entries()) {
          if (!assetIds.has(assetId)) {
            throw new Error(`${location}/scenes/${index}/data/imageAssetIds/${assetIndex} is absent from template assets`);
          }
        }
      }
    }
    if (scene.layout?.kind === 'flow') {
      if (!plan.flow) throw new Error(`${location}/scenes/${index}/layout requires /flow`);
      flowScenes.push({ index, step: scene.layout.step });
    }
  }
  if (plan.flow && (flowScenes.length !== 3
    || flowScenes.some(({ index, step }, offset) => step !== offset + 1 || index !== flowScenes[0].index + offset))) {
    throw new Error(`${location}/scenes must contain consecutive flow steps 1, 2 and 3 in order`);
  }
  return plan;
}
