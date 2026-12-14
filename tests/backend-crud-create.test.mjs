// Property tests for create (POST {basePath}) in the CRUD core.
// Runs createCrudHandler against Fake_DB with an injected clock and ID generator,
// so every expected value is predictable. Replay a failure with PBT_SEED=<seed>.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrudHandler } from '../infra/lambda/lib/crud.mjs';
import { CORS } from '../infra/lambda/lib/http.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import {
  forAll, genEntity, genValidBody, genDateTime, genNonBlankString, genBlank, genWhitespace,
  genMalformedBody,
} from './helpers/prng.mjs';

const RUNS = 100;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const ID_SUFFIX_CHARS = [...'abcdefghijklmnopqrstuvwxyz0123456789'];

// ---------------------------------------------------------------------------
// Shared helpers (reused by the create/read, missing-field, and non-object tests)

/**
 * Build a handler over a fresh Fake_DB. `now` and `newId` are deterministic per call
 * site; the IDs that `newId` hands out are recorded in `issuedIds`.
 */
function setup(entity, rng, { items = [] } = {}) {
  const db = createFakeDb({ idField: entity.idField, items });
  const timestamp = genDateTime(rng);
  const issuedIds = [];
  const newId = () => {
    let id = '';
    for (let i = 0; i < 8; i++) id += rng.pick(ID_SUFFIX_CHARS);
    issuedIds.push(id);
    return id;
  };
  const handler = createCrudHandler(entity, db, { now: () => timestamp, newId });
  return { db, handler, timestamp, issuedIds };
}

/** API Gateway proxy event for a POST on the entity collection path. */
function postEvent(entity, body) {
  return {
    httpMethod: 'POST',
    resource: entity.basePath,
    path: entity.basePath,
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' || body === null ? body : JSON.stringify(body),
  };
}

/** Parse a proxy response body. */
function parseBody(res) {
  return JSON.parse(res.body);
}

// Valid create body for a random entity, including extras and a client ID. For
// entities with a `status` default, `status` is sometimes omitted, sometimes null,
// and sometimes a client value, so both the default and the pass-through are covered.
const genCreateCase = (rng) => {
  const entity = genEntity(rng);
  const body = genValidBody(entity, { extras: true })(rng);
  if (entity.defaults && 'status' in entity.defaults) {
    const mode = rng.int(0, 2);
    if (mode === 1) body.status = null;
    if (mode === 2) body.status = genNonBlankString(rng, { max: 12 });
  }
  return { entity, body };
};

// ---------------------------------------------------------------------------
// Property 6

// Feature: hr-demo-backend, Property 6: Create stores a well-formed item
// **Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.6**
test('Feature: hr-demo-backend, Property 6: For any valid create body (including extra fields and a client ID), POST responds 201 with the stored item, a server-generated prefixed ID, equal ISO 8601 UTC created_at/updated_at, and status defaults for time-off/tickets', async () => {
  await forAll(genCreateCase, async ({ entity, body }, rng) => {
    const { db, handler, timestamp, issuedIds } = setup(entity, rng);
    const res = await handler(postEvent(entity, body));

    // 10.2: 201 with the stored item.
    assert.equal(res.statusCode, 201, `expected 201, got ${res.statusCode}: ${res.body}`);
    const item = parseBody(res);
    const stored = db.snapshot();
    assert.equal(stored.length, 1);
    assert.deepEqual(item, stored[0]);

    // 10.3: ID = idPrefix + server-generated value; any client ID is ignored.
    assert.equal(issuedIds.length, 1);
    assert.equal(item[entity.idField], entity.idPrefix + issuedIds[0]);

    // 10.4: created_at === updated_at === current time, ISO 8601 UTC.
    assert.match(item.created_at, ISO_UTC);
    assert.equal(item.created_at, timestamp);
    assert.equal(item.updated_at, item.created_at);

    // 10.5 / 10.6: status default when the body omits it (absent or null).
    const expected = { ...body };
    for (const [k, v] of Object.entries(entity.defaults ?? {})) {
      if (expected[k] === undefined || expected[k] === null) expected[k] = v;
    }
    if (entity.key === 'time-off' && (body.status === undefined || body.status === null)) {
      assert.equal(item.status, 'pending');
    }
    if (entity.key === 'tickets' && (body.status === undefined || body.status === null)) {
      assert.equal(item.status, 'open');
    }

    // Every other client field is stored unchanged.
    Object.assign(expected, {
      [entity.idField]: entity.idPrefix + issuedIds[0],
      created_at: timestamp,
      updated_at: timestamp,
    });
    assert.deepEqual(item, expected);
  }, { runs: RUNS });
});

// ---------------------------------------------------------------------------
// Property 7

/** API Gateway proxy event for a GET of a single item by ID. */
function getByIdEvent(entity, id) {
  return {
    httpMethod: 'GET',
    resource: `${entity.basePath}/{${entity.idField}}`,
    path: `${entity.basePath}/${encodeURIComponent(id)}`,
    headers: {},
    pathParameters: { [entity.idField]: id },
    body: null,
  };
}

// Feature: hr-demo-backend, Property 7: Create then read round-trip
// **Validates: Requirements 10.9**
test('Feature: hr-demo-backend, Property 7: For any valid create body, POST followed by GET of the returned ID returns an item equal to the POST response', async () => {
  await forAll(genCreateCase, async ({ entity, body }, rng) => {
    const { handler } = setup(entity, rng);

    const created = await handler(postEvent(entity, body));
    assert.equal(created.statusCode, 201, `expected 201, got ${created.statusCode}: ${created.body}`);
    const item = parseBody(created);
    const id = item[entity.idField];

    const read = await handler(getByIdEvent(entity, id));
    assert.equal(read.statusCode, 200, `expected 200, got ${read.statusCode}: ${read.body}`);
    assert.deepEqual(parseBody(read), item);
  }, { runs: RUNS });
});

// ---------------------------------------------------------------------------
// Property 8

// Valid create body with a non-empty subset of required fields made missing: each
// chosen field is deleted, set to null, or set to an empty/whitespace-only string.
// The table is pre-seeded with one stored item so "unchanged" is a real check.
const genMissingCase = (rng) => {
  const { entity, body } = genCreateCase(rng);
  const missing = rng.subset(entity.required, 1);
  const modes = {};
  for (const field of missing) {
    const mode = rng.pick(['delete', 'null', 'blank', 'whitespace']);
    modes[field] = mode;
    if (mode === 'delete') delete body[field];
    else if (mode === 'null') body[field] = null;
    else if (mode === 'blank') body[field] = genBlank(rng);
    else body[field] = genWhitespace(rng);
  }
  const seeded = {
    ...genValidBody(entity)(rng),
    [entity.idField]: entity.idPrefix + 'SEED0001',
    created_at: '2024-01-01T00:00:00.000Z',
    updated_at: '2024-01-01T00:00:00.000Z',
  };
  return { entity, body, missing, modes, seeded };
};

// Feature: hr-demo-backend, Property 8: Missing required fields are named
// **Validates: Requirements 10.8**
test('Feature: hr-demo-backend, Property 8: For any valid create body with a non-empty subset of required fields removed or blanked (empty or whitespace-only), POST responds 400 with an Error_Body that names exactly that subset', async () => {
  await forAll(genMissingCase, async ({ entity, body, missing, seeded }, rng) => {
    const { db, handler, issuedIds } = setup(entity, rng, { items: [seeded] });
    const before = db.snapshot();

    const res = await handler(postEvent(entity, body));

    assert.equal(res.statusCode, 400, `expected 400, got ${res.statusCode}: ${res.body}`);
    // Error_Body names exactly the missing subset, in the entity's required-field order.
    assert.deepEqual(parseBody(res), { message: `Missing required fields: ${missing.join(', ')}` });

    // Nothing was written and no ID was issued.
    assert.deepEqual(db.snapshot(), before);
    assert.equal(issuedIds.length, 0);
  }, { runs: RUNS });
});

// ---------------------------------------------------------------------------
// Property 9

/** API Gateway proxy event for a PUT on a single item path. `body` is passed through. */
function putEvent(entity, id, body) {
  return {
    httpMethod: 'PUT',
    resource: `${entity.basePath}/{${entity.idField}}`,
    path: `${entity.basePath}/${encodeURIComponent(id)}`,
    headers: { 'Content-Type': 'application/json' },
    pathParameters: { [entity.idField]: id },
    body,
  };
}

// Malformed body (not JSON, or JSON that is not an object) sent as POST or PUT,
// sometimes base64-encoded the way API Gateway delivers binary payloads. The table
// holds one stored item, which is also the PUT target.
const genNonObjectCase = (rng) => {
  const entity = genEntity(rng);
  const raw = genMalformedBody(rng);
  const base64 = typeof raw === 'string' && raw !== '' && rng.int(0, 1) === 1;
  const seeded = {
    ...genValidBody(entity)(rng),
    [entity.idField]: entity.idPrefix + 'SEED0001',
    created_at: '2024-01-01T00:00:00.000Z',
    updated_at: '2024-01-01T00:00:00.000Z',
  };
  return { entity, raw, base64, method: rng.pick(['POST', 'PUT']), seeded };
};

// Feature: hr-demo-backend, Property 9: Non-object bodies are rejected on create and update
// **Validates: Requirements 10.7, 11.4**
test('Feature: hr-demo-backend, Property 9: For any request body that is not valid JSON or not a JSON object (plain or base64-encoded), POST {basePath} and PUT {basePath}/{id} respond 400 with CORS headers and an Error_Body, and the table is unchanged', async () => {
  await forAll(genNonObjectCase, async ({ entity, raw, base64, method, seeded }, rng) => {
    const { db, handler, issuedIds } = setup(entity, rng, { items: [seeded] });
    const before = db.snapshot();

    const body = base64 ? Buffer.from(raw, 'utf8').toString('base64') : raw;
    const event = method === 'POST'
      ? postEvent(entity, body)
      : putEvent(entity, seeded[entity.idField], body);
    if (base64) event.isBase64Encoded = true;

    const res = await handler(event);

    assert.equal(res.statusCode, 400, `expected 400 for ${method} ${JSON.stringify(raw)}, got ${res.statusCode}: ${res.body}`);
    for (const [k, v] of Object.entries(CORS)) assert.equal(res.headers[k], v, `missing CORS header ${k}`);
    const err = parseBody(res);
    assert.deepEqual(Object.keys(err), ['message']);
    assert.equal(typeof err.message, 'string');
    assert.ok(err.message.length > 0);

    // Nothing was written and no ID was issued.
    assert.deepEqual(db.snapshot(), before);
    assert.equal(issuedIds.length, 0);
  }, { runs: RUNS });
});
