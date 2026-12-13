import { readFileSync } from 'node:fs';
import Ajv from 'ajv';

const ajv = new Ajv({ allErrors: true, strictRequired: false });
const schemas = new Map();
for (const [key, file] of [
  ['slide-plan/v1', './slide-plan.v1.schema.json'],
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

export function validate(name, value, location = name) {
  const check = ajv.getSchema(name);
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
  if (name !== 'content/v1') return schema;
  const slide = schemas.get('slide-plan/v1');
  return {
    ...schema,
    properties: { ...schema.properties, metadata: slide.properties.metadata },
    definitions: slide.definitions,
  };
}

export function validatePlan(name, plan, assetIds, location) {
  validate(name, plan, location);
  const ids = new Set();
  for (const [index, scene] of (plan.scenes ?? []).entries()) {
    if (ids.has(scene.id)) throw new Error(`${location}/scenes/${index}/id is duplicated`);
    ids.add(scene.id);
    if (scene.layout.kind === 'image' && !assetIds.has(scene.layout.assetId)) {
      throw new Error(`${location}/scenes/${index}/layout/assetId is absent from template assets`);
    }
  }
  return plan;
}
