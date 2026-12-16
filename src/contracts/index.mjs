import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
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
  ['config/v1', './config.v1.schema.json'],
  ['video-settings/v1', './video-settings.v1.schema.json'],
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
    throw new Error(errors.join('; '));
  }
  return value;
}

export function promptSchema(name, { chibi = false, frameLibrary = false, repoCard = false } = {}) {
  const schema = schemas.get(name);
  if (name === 'slide-plan/v1') {
    const prompt = structuredClone(schema);
    if (chibi) {
      prompt.required.push('flow');
    } else {
      delete prompt.properties.flow;
      delete prompt.definitions.flow;
      delete prompt.definitions.flowLayout;
      const layout = prompt.properties.scenes.items.properties.layout;
      layout.oneOf = layout.oneOf.filter((entry) => entry.$ref !== '#/definitions/flowLayout');
    }
    if (!repoCard) {
      const layout = prompt.properties.scenes.items.properties.layout;
      for (const key of ['repo', 'workflow', 'code']) {
        delete prompt.definitions[key];
        layout.oneOf = layout.oneOf.filter((entry) => entry.$ref !== `#/definitions/${key}`);
      }
    }
    return prompt;
  }
  if (!['content/v1', 'tour-plan/v1', 'frame-plan/v1', 'ads-plan/v1'].includes(name)) return schema;
  const slide = schemas.get('slide-plan/v1');
  const definitions = ['id', 'shortText', 'text'];
  if (name === 'content/v1') definitions.push('title', 'bullets', 'image');
  const prompt = structuredClone(schema);
  if (name === 'tour-plan/v1' && !chibi) {
    delete prompt.properties.scenes.items.properties.chibi;
    delete prompt.definitions.box;
  }
  if (name === 'frame-plan/v1') {
    if (!frameLibrary) delete prompt.properties.scenes.items.properties.data;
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
    ...Object.fromEntries(definitions.map((key) => [key, slide.definitions[key]])),
    ...(chibi && name === 'tour-plan/v1' && { box: prompt.definitions.box }),
  };
  return {
    ...prompt,
    properties: { ...prompt.properties, metadata: slide.properties.metadata,
      ...(['tour-plan/v1', 'frame-plan/v1', 'ads-plan/v1'].includes(name) && { narration: slide.properties.narration }) },
    definitions: mergedDefinitions,
  };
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
