import { readFileSync } from 'node:fs';
import Ajv from 'ajv';

const ajv = new Ajv({ allErrors: true, strictRequired: false });
const schemas = new Map();
for (const name of ['slide-plan', 'content', 'config', 'template', 'request', 'event', 'run']) {
  const schema = JSON.parse(readFileSync(new URL(`./${name}.v1.schema.json`, import.meta.url), 'utf8'));
  schemas.set(`${name}/v1`, schema);
  ajv.addSchema(schema, name + '/v1');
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
