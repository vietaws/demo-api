// Property tests for PUT {basePath}/{id} (update/merge) in the CRUD core.
// Runs createCrudHandler against the in-memory Fake_DB; no network, no AWS SDK.
//
// Shared helpers live at the top so later update properties (idempotence, missing-ID
// 404) can be appended to this file and reuse them.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrudHandler } from '../infra/lambda/lib/crud.mjs';
import { ENTITIES } from '../infra/lambda/entities.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import {
  forAll, genEntity, genValidBody, genJsonObject, genJsonValue, genId, genDateTime,
} from './helpers/prng.mjs';

const RUNS = 100;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// ---------------------------------------------------------------------------
// Shared helpers

/** Deterministic clock: each call returns a later ISO 8601 UTC timestamp. */
function makeClock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  const clock = () => new Date((t += 1000)).toISOString();
  clock.last = () => new Date(t).toISOString();
  return clock;
}

/** API Gateway proxy event for PUT {basePath}/{idField}. */
function putEvent(entity, id, body) {
  return {
    httpMethod: 'PUT',
    resource: `${entity.basePath}/{${entity.idField}}`,
    path: `${entity.basePath}/${encodeURIComponent(id)}`,
    pathParameters: { [entity.idField]: id },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
}

/** Stored item for `entity`: valid fields plus extras, an ID, and timestamps. */
function genStoredItem(entity, rng) {
  const ts = genDateTime(rng);
  return {
    ...genValidBody(entity, { extras: true })(rng),
    [entity.idField]: genId(rng, entity.idPrefix),
    created_at: ts,
    updated_at: ts,
  };
}

/**
 * Update body: an arbitrary JSON object, plus overrides of some stored fields, and
 * sometimes attempts to change the server-owned ID field and timestamps.
 */
function genUpdateBody(entity, stored, rng) {
  const body = genJsonObject(rng);
  for (const key of rng.subset(Object.keys(stored), 0, 3)) body[key] = genJsonValue(rng, 2);
  if (rng.bool(0.3)) body[entity.idField] = genId(rng, entity.idPrefix);
  if (rng.bool(0.3)) body.created_at = genDateTime(rng);
  if (rng.bool(0.3)) body.updated_at = genDateTime(rng);
  return body;
}

/** Entity, a table holding the target item plus 0-3 others, and an update body. */
function genUpdateCase(rng) {
  const entity = genEntity(rng);
  const target = genStoredItem(entity, rng);
  const seen = new Set([target[entity.idField]]);
  const others = Array.from({ length: rng.int(0, 3) }, () => genStoredItem(entity, rng))
    .filter((o) => !seen.has(o[entity.idField]) && seen.add(o[entity.idField]));
  const body = genUpdateBody(entity, target, rng);
  return { entityKey: entity.key, target, others, body };
}

const entityOf = (key) => ENTITIES.find((e) => e.key === key);

// ---------------------------------------------------------------------------
// Properties

// Feature: hr-demo-backend, Property 10: Update merges and preserves identity
// For any stored item and any JSON object body, PUT {basePath}/{id} responds 200 with
// the stored item overlaid with the body fields, except that the ID field and
// created_at are unchanged and updated_at is set to the current time in ISO 8601 UTC.
// **Validates: Requirements 11.1, 11.2**
test('Feature: hr-demo-backend, Property 10: Update merges and preserves identity', async () => {
  await forAll(genUpdateCase, async ({ entityKey, target, others, body }) => {
    const entity = entityOf(entityKey);
    const id = target[entity.idField];
    const db = createFakeDb({ idField: entity.idField, items: [target, ...others] });
    const now = makeClock();
    const handler = createCrudHandler(entity, db, { now });

    const res = await handler(putEvent(entity, id, body));
    assert.equal(res.statusCode, 200, res.body);

    const item = JSON.parse(res.body);
    const expected = {
      ...target,
      ...body,
      [entity.idField]: id,
      created_at: target.created_at,
      updated_at: now.last(),
    };
    assert.deepEqual(item, expected);
    assert.match(item.updated_at, ISO_UTC);

    // The table holds the merged item; other items are untouched.
    const byId = new Map(db.snapshot().map((i) => [i[entity.idField], i]));
    assert.equal(byId.size, 1 + others.length);
    assert.deepEqual(byId.get(id), expected);
    for (const other of others) assert.deepEqual(byId.get(other[entity.idField]), other);
  }, { runs: RUNS });
});

// Feature: hr-demo-backend, Property 11: Update is idempotent except for updated_at
// For any stored item and any update body, applying the same PUT twice produces the
// same stored fields as applying it once, apart from updated_at.
// **Validates: Requirements 11.5**
test('Feature: hr-demo-backend, Property 11: Update is idempotent except for updated_at', async () => {
  const withoutUpdatedAt = ({ updated_at: _ignored, ...rest }) => rest;

  await forAll(genUpdateCase, async ({ entityKey, target, others, body }) => {
    const entity = entityOf(entityKey);
    const id = target[entity.idField];
    const db = createFakeDb({ idField: entity.idField, items: [target, ...others] });
    const now = makeClock();
    const handler = createCrudHandler(entity, db, { now });

    const first = await handler(putEvent(entity, id, body));
    assert.equal(first.statusCode, 200, first.body);
    const afterOnce = db.snapshot();

    const second = await handler(putEvent(entity, id, body));
    assert.equal(second.statusCode, 200, second.body);
    const afterTwice = db.snapshot();

    // Responses agree on every field except updated_at.
    const once = JSON.parse(first.body);
    const twice = JSON.parse(second.body);
    assert.deepEqual(withoutUpdatedAt(twice), withoutUpdatedAt(once));
    assert.match(twice.updated_at, ISO_UTC);

    // The table agrees too: same items, same fields apart from the target's updated_at.
    const key = (i) => i[entity.idField];
    const norm = (items) => new Map(items.map((i) => [key(i), withoutUpdatedAt(i)]));
    assert.deepEqual(norm(afterTwice), norm(afterOnce));
    for (const other of others) {
      assert.deepEqual(afterTwice.find((i) => key(i) === key(other)), other);
    }
  }, { runs: RUNS });
});

// Feature: hr-demo-backend, Property 12: Update of a missing ID is a no-op 404
// For any entity and any ID absent from the table, PUT {basePath}/{id} responds 404
// with an Error_Body and leaves the table unchanged.
// **Validates: Requirements 11.3**
test('Feature: hr-demo-backend, Property 12: Update of a missing ID is a no-op 404', async () => {
  const { CORS } = await import('../infra/lambda/lib/http.mjs');

  // Entity, a table of 0-4 items, an ID absent from that table, and an update body.
  const genMissingCase = (rng) => {
    const entity = genEntity(rng);
    const seen = new Set();
    const items = Array.from({ length: rng.int(0, 4) }, () => genStoredItem(entity, rng))
      .filter((i) => !seen.has(i[entity.idField]) && seen.add(i[entity.idField]));
    let missingId;
    do missingId = genId(rng, entity.idPrefix); while (seen.has(missingId));
    const body = genUpdateBody(entity, items[0] ?? genStoredItem(entity, rng), rng);
    return { entityKey: entity.key, items, missingId, body };
  };

  await forAll(genMissingCase, async ({ entityKey, items, missingId, body }) => {
    const entity = entityOf(entityKey);
    const db = createFakeDb({ idField: entity.idField, items });
    const before = db.snapshot();
    const handler = createCrudHandler(entity, db, { now: makeClock() });

    const res = await handler(putEvent(entity, missingId, body));
    assert.equal(res.statusCode, 404, res.body);

    // CORS headers and Error_Body { message: string }.
    for (const [k, v] of Object.entries(CORS)) assert.equal(res.headers?.[k], v, `CORS header ${k}`);
    assert.match(res.headers?.['Content-Type'] ?? '', /^application\/json\b/);
    const parsed = JSON.parse(res.body);
    assert.deepEqual(Object.keys(parsed), ['message']);
    assert.equal(typeof parsed.message, 'string');

    // The table is unchanged: no item created or modified.
    assert.deepEqual(db.snapshot(), before);
  }, { runs: RUNS });
});
