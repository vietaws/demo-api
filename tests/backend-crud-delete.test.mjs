// Property 13: delete removes the item, and the ID is not found afterward.
// Runs the CRUD core against Fake_DB; no network, no AWS SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrudHandler } from '../infra/lambda/lib/crud.mjs';
import { CORS } from '../infra/lambda/lib/http.mjs';
import { byKey } from '../infra/lambda/entities.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import { forAll, genEntity, genValidBody, genId, genDateTime } from './helpers/prng.mjs';

const RUNS = 100;

function itemEvent(cfg, method, id) {
  return {
    httpMethod: method,
    resource: `${cfg.basePath}/{${cfg.idField}}`,
    path: `${cfg.basePath}/${encodeURIComponent(id)}`,
    pathParameters: { [cfg.idField]: id },
    body: null,
  };
}

function assertCors(res) {
  for (const [k, v] of Object.entries(CORS)) assert.equal(res.headers?.[k], v, `CORS header ${k}`);
}

function assertNotFound(res, label) {
  assert.equal(res.statusCode, 404, `${label}: status`);
  assertCors(res);
  assert.equal(res.headers['Content-Type'], 'application/json', `${label}: content type`);
  const body = JSON.parse(res.body);
  assert.equal(typeof body.message, 'string', `${label}: Error_Body message`);
}

// A table of 1-8 stored items for a random entity, with unique prefixed IDs,
// and the index of the item to delete.
function genScenario(rng) {
  const cfg = genEntity(rng);
  const count = rng.int(1, 8);
  const ids = new Set();
  while (ids.size < count) ids.add(genId(rng, cfg.idPrefix));
  const items = [...ids].map((id) => {
    const ts = genDateTime(rng);
    return { ...genValidBody(cfg, { extras: true })(rng), [cfg.idField]: id, created_at: ts, updated_at: ts };
  });
  return { entityKey: cfg.key, items, target: rng.int(0, count - 1) };
}

test('Feature: hr-demo-backend, Property 13: Delete removes the item and is not found afterward', async () => {
  // **Validates: Requirements 12.1, 12.2, 12.3**
  await forAll(genScenario, async ({ entityKey, items, target }) => {
    const cfg = byKey(entityKey);
    const db = createFakeDb({ idField: cfg.idField, items });
    const handler = createCrudHandler(cfg, db);
    const id = items[target][cfg.idField];
    const before = db.snapshot();

    // 12.1: 204, empty body, CORS; only the target item is removed.
    const del = await handler(itemEvent(cfg, 'DELETE', id));
    assert.equal(del.statusCode, 204);
    assert.equal(del.body, '');
    assertCors(del);
    assert.deepEqual(db.snapshot(), before.filter((it) => it[cfg.idField] !== id));

    // 12.3: GET of the deleted ID is 404.
    assertNotFound(await handler(itemEvent(cfg, 'GET', id)), 'GET after delete');

    // 12.2: a second DELETE of the same ID is 404 and changes nothing.
    const after = db.snapshot();
    assertNotFound(await handler(itemEvent(cfg, 'DELETE', id)), 'second DELETE');
    assert.deepEqual(db.snapshot(), after);
  }, { runs: RUNS });
});

test('DELETE of an ID that never existed responds 404 with an Error_Body', async () => {
  const cfg = byKey('employees');
  const db = createFakeDb({ idField: cfg.idField, items: [{ [cfg.idField]: 'EMP-001', name: 'A' }] });
  const handler = createCrudHandler(cfg, db);
  assertNotFound(await handler(itemEvent(cfg, 'DELETE', 'EMP-999')), 'missing DELETE');
  assert.equal(db.snapshot().length, 1);
});
