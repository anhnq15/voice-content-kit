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
  ['content/v1', './content.v1.schema.json'],
  ['config/v1', './config.v1.schema.json'],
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

export function promptSchema(name) {
  const schema = schemas.get(name);
  if (!['content/v1', 'tour-plan/v1'].includes(name)) return schema;
  const slide = schemas.get('slide-plan/v1');
  return {
    ...schema,
    properties: { ...schema.properties, metadata: slide.properties.metadata,
      ...(name === 'tour-plan/v1' && { narration: slide.properties.narration }) },
    definitions: name === 'tour-plan/v1'
      ? Object.fromEntries(['id', 'shortText', 'text'].map((key) => [key, slide.definitions[key]]))
      : slide.definitions,
  };
}

export function validatePlan(name, plan, assetIds, location) {
  validate(name, plan, location);
  const ids = new Set();
  for (const [index, scene] of (plan.scenes ?? []).entries()) {
    if (ids.has(scene.id)) throw new Error(`${location}/scenes/${index}/id is duplicated`);
    ids.add(scene.id);
    if (name === 'tour-plan/v1' && !assetIds.has(scene.page)) {
      throw new Error(`${location}/scenes/${index}/page is absent from template assets`);
    }
    if (scene.layout?.kind === 'image' && !assetIds.has(scene.layout.assetId)) {
      throw new Error(`${location}/scenes/${index}/layout/assetId is absent from template assets`);
    }
  }
  return plan;
}
