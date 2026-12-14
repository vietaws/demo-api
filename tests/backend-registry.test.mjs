import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ENTITIES, byKey } from '../infra/lambda/entities.mjs';
import { ENTITIES as FRONTEND_ENTITIES } from '../js/entities.js';

const schema = JSON.parse(readFileSync(new URL('../api-schema.json', import.meta.url), 'utf8'));

// Reads the POST request body `required` list for a collection path. Returns
// undefined when any level is missing so a schema change fails the assertion
// with a clear message instead of a TypeError.
function postRequired(path) {
  const body = schema.paths?.[path]?.post?.requestBody?.content?.['application/json']?.schema;
  return body?.required;
}

// Requirement 10.1, 25.7
test('backend registry covers the same entity keys as the frontend registry, in order', () => {
  assert.deepEqual(ENTITIES.map((e) => e.key), FRONTEND_ENTITIES.map((e) => e.key));
});

// Requirement 10.1, 25.7
for (const entity of ENTITIES) {
  test(`${entity.key}: required equals POST ${entity.basePath} request body required list`, () => {
    const required = postRequired(entity.basePath);
    assert.ok(Array.isArray(required), `api-schema.json has no POST required list for ${entity.basePath}`);
    assert.deepEqual(entity.required, required);
  });

  test(`${entity.key}: basePath, idField, listKey match js/entities.js`, () => {
    const fe = FRONTEND_ENTITIES.find((e) => e.key === entity.key);
    assert.ok(fe, `js/entities.js has no entity ${entity.key}`);
    assert.equal(entity.basePath, fe.listPath);
    assert.equal(entity.idField, fe.idParam);
    assert.equal(entity.listKey, fe.listKey);
  });
}

test('byKey returns the matching entity and undefined for unknown keys', () => {
  for (const e of ENTITIES) assert.equal(byKey(e.key), e);
  assert.equal(byKey('nope'), undefined);
});
