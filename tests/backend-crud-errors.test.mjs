// Error-path and response-envelope properties for the CRUD core (createCrudHandler).
// Runs against Fake_DB, so no network and no AWS SDK.
//
// Layout (later tasks append below the "Properties" section):
//   Shared helpers      handler setup, event generators, envelope assertions, console capture
//   Properties          one `test(...)` per design property / unit test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrudHandler, encodeToken } from '../infra/lambda/lib/crud.mjs';
import { CORS } from '../infra/lambda/lib/http.mjs';
import { ENTITIES } from '../infra/lambda/entities.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import {
  createRng,
  forAll,
  oneOf,
  arrayOf,
  genString,
  genId,
  genJsonObject,
  genValidBody,
  genEntity,
  genMalformedBody,
  genToken,
  genMethod,
} from './helpers/prng.mjs';

const RUNS = 150;
const FIXED_NOW = '2025-01-01T00:00:00.000Z';

// ---------------------------------------------------------------------------
// Shared helpers

/** Stored item for `entity` with a fresh ID and timestamps. */
function genStoredItem(entity) {
  const body = genValidBody(entity);
  return (rng) => ({
    ...body(rng),
    [entity.idField]: genId(rng, entity.idPrefix),
    created_at: FIXED_NOW,
    updated_at: FIXED_NOW,
  });
}

/** Handler over a Fake_DB seeded with `items`; `fail` makes every db call reject. */
function makeHandler(entity, { items = [], fail } = {}) {
  const db = createFakeDb({ idField: entity.idField, items, fail });
  let n = 0;
  const handler = createCrudHandler(entity, db, {
    now: () => FIXED_NOW,
    newId: () => `ID${String(n++).padStart(6, '0')}`,
  });
  return { handler, db };
}

// Resource strings: the entity's collection and item routes, plus paths no route serves.
function genResource(rng, entity) {
  switch (rng.int(0, 5)) {
    case 0:
    case 1: return entity.basePath;
    case 2:
    case 3: return `${entity.basePath}/{${rng.bool(0.8) ? entity.idField : 'id'}}`;
    case 4: return rng.pick(['/', '/unknown', `${entity.basePath}/{a}/{b}`, `${entity.basePath}x`, '']);
    default: return rng.bool() ? undefined : `/${genString(rng, { min: 0, max: 12 })}`;
  }
}

// Path parameters: absent, empty, a stored ID, a random ID, or a broken URL encoding.
function genPathParameters(rng, entity, ids) {
  switch (rng.int(0, 5)) {
    case 0: return rng.bool() ? undefined : null;
    case 1: return {};
    case 2: return { [entity.idField]: ids.length > 0 ? rng.pick(ids) : genId(rng, entity.idPrefix) };
    case 3: return { [entity.idField]: genId(rng, rng.bool() ? entity.idPrefix : '') };
    case 4: return { [entity.idField]: rng.pick(['', '%', '%E0%A4%A', encodeURIComponent(genString(rng))]) };
    default: return { id: genString(rng, { min: 0, max: 10 }) };
  }
}

// Query parameters, mostly exercising employees pagination (limit / next_token).
function genQuery(rng, entity) {
  if (rng.bool(0.4)) return rng.bool() ? undefined : null;
  const q = {};
  if (rng.bool()) {
    q.limit = rng.pick([
      '1', '50', '100', '0', '101', '-1', '1.5', 'abc', '', ' 5', String(rng.int(-200, 300)),
    ]);
  }
  if (rng.bool()) {
    q.next_token = rng.pick([
      encodeToken({ [entity.idField]: genId(rng, entity.idPrefix) }),
      encodeToken({ other: 'x' }),
      encodeToken([1, 2]),
      'not a token!',
      '',
      genString(rng, { min: 1, max: 20 }),
    ]);
  }
  return q;
}

// Body: valid create body, arbitrary JSON object, or malformed (non-object / invalid JSON).
function genBody(rng, entity) {
  switch (rng.int(0, 3)) {
    case 0: return JSON.stringify(genValidBody(entity, { extras: true })(rng));
    case 1: return JSON.stringify(genJsonObject(rng));
    case 2: return genMalformedBody(rng);
    default: return undefined;
  }
}

/**
 * Scenario: an entity, a seeded table (optionally failing), and an API Gateway proxy
 * event that may be well-formed or malformed in any field. A small share of events
 * are not proxy events at all ({} or null).
 */
const genScenario = (rng) => {
  const entity = genEntity(rng);
  const items = arrayOf(genStoredItem(entity), { min: 0, max: 6 })(rng);
  const ids = items.map((i) => i[entity.idField]);
  const fail = rng.bool(0.25) ? rng.pick([true, 'db unavailable']) : undefined;

  let event;
  if (rng.bool(0.05)) {
    event = rng.bool() ? {} : null;
  } else {
    event = {
      httpMethod: rng.bool(0.9) ? genMethod(rng) : oneOf(
        () => undefined, () => '', (r) => genMethod(r).toLowerCase(), () => 'TRACE',
      )(rng),
      resource: genResource(rng, entity),
      pathParameters: genPathParameters(rng, entity, ids),
      queryStringParameters: genQuery(rng, entity),
      body: genBody(rng, entity),
      headers: rng.bool() ? { Authorization: `Bearer ${genToken(rng)}` } : undefined,
      requestContext: rng.bool()
        ? { authorizer: { claims: rng.bool() ? { email: 'hr.user@example.com' } : {} } }
        : undefined,
    };
  }
  return { entityKey: entity.key, entity, items, fail, event };
};

/** Header lookup ignoring case. */
function header(headers, name) {
  const key = Object.keys(headers || {}).find((k) => k.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : headers[key];
}

/** Every response carries all CORS headers with their configured values (Requirement 8.1). */
function assertCors(res) {
  assert.ok(res && typeof res === 'object', 'handler must return a response object');
  for (const [name, value] of Object.entries(CORS)) {
    assert.equal(header(res.headers, name), value, `missing or wrong CORS header ${name}`);
  }
}

/** Status >= 400 has Content-Type application/json and body exactly {"message": string} (Requirement 15.1). */
function assertErrorBody(res) {
  assert.match(header(res.headers, 'Content-Type') ?? '', /^application\/json\b/);
  assert.equal(typeof res.body, 'string', 'error body must be a string');
  const parsed = JSON.parse(res.body);
  assert.ok(parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed), 'error body must be an object');
  assert.deepEqual(Object.keys(parsed), ['message']);
  assert.equal(typeof parsed.message, 'string');
}

/**
 * Run `fn` with console.error/console.log captured. Returns { result, logs }.
 * Keeps expected 500-path log lines out of the test output.
 */
async function withCapturedConsole(fn) {
  const logs = [];
  const original = { error: console.error, log: console.log };
  console.error = (...args) => logs.push(args.map(String).join(' '));
  console.log = (...args) => logs.push(args.map(String).join(' '));
  try {
    return { result: await fn(), logs };
  } finally {
    console.error = original.error;
    console.log = original.log;
  }
}

// ---------------------------------------------------------------------------
// Properties

test('Feature: hr-demo-backend, Property 1: Response envelope on every response', async () => {
  // **Validates: Requirements 8.1, 15.1**
  const seen = new Set();
  await forAll(genScenario, async ({ entity, items, fail, event }) => {
    const { handler } = makeHandler(entity, { items, fail });
    const { result: res } = await withCapturedConsole(() => handler(event));
    assertCors(res);
    assert.ok(Number.isInteger(res.statusCode), 'statusCode must be an integer');
    seen.add(res.statusCode);
    if (res.statusCode >= 400) assertErrorBody(res);
  }, { runs: RUNS });

  // Guard against a generator that never reaches the error paths.
  for (const status of [400, 404, 405, 500]) {
    assert.ok(seen.has(status), `generator never produced a ${status} response (saw ${[...seen].join(', ')})`);
  }
});

// Methods the base CRUD handler (no extraRoutes) serves on each known path.
// OPTIONS is answered by the API Gateway MOCK integration, so the Lambda never serves it
// and returns 405 if it does receive one (design routing table: "any other method").
const SUPPORTED = {
  collection: new Set(['GET', 'POST']),
  item: new Set(['GET', 'PUT', 'DELETE']),
};

/**
 * Unsupported-method scenario: a known path (collection or item route) and a method
 * that path does not serve. Methods come from standard verbs, extra verbs, random
 * uppercase tokens, and case variants (the handler compares methods case-insensitively).
 */
const genUnsupportedScenario = (rng) => {
  const entity = genEntity(rng);
  const items = arrayOf(genStoredItem(entity), { min: 0, max: 4 })(rng);
  const ids = items.map((i) => i[entity.idField]);
  const kind = rng.bool() ? 'collection' : 'item';
  const supported = SUPPORTED[kind];

  const candidates = [
    'GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE', 'CONNECT',
    genString(rng, { min: 1, max: 10, alphabet: [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'] }),
  ].filter((m) => !supported.has(m.toUpperCase()));
  let method = rng.pick(candidates);
  if (rng.bool(0.2)) method = method.toLowerCase();

  const resource = kind === 'collection'
    ? entity.basePath
    : `${entity.basePath}/{${rng.bool(0.8) ? entity.idField : 'id'}}`;

  const event = {
    httpMethod: method,
    resource,
    pathParameters: kind === 'item' ? genPathParameters(rng, entity, ids) : undefined,
    queryStringParameters: genQuery(rng, entity),
    body: genBody(rng, entity),
    headers: rng.bool() ? { Authorization: `Bearer ${genToken(rng)}` } : undefined,
  };
  // A failing db must not matter: the method check happens before any db call.
  const fail = rng.bool(0.25) ? true : undefined;
  return { entity, items, fail, kind, event };
};

test('Feature: hr-demo-backend, Property 18: Unsupported method is 405', async () => {
  // **Validates: Requirements 15.2**
  await forAll(genUnsupportedScenario, async ({ entity, items, fail, kind, event }) => {
    assert.ok(!SUPPORTED[kind].has(event.httpMethod.toUpperCase()), 'generator produced a supported method');
    const { handler, db } = makeHandler(entity, { items, fail });
    const before = db.snapshot();
    const { result: res, logs } = await withCapturedConsole(() => handler(event));

    assert.equal(res.statusCode, 405, `${event.httpMethod} ${event.resource} -> ${res.statusCode}`);
    assertCors(res);
    assertErrorBody(res);
    assert.deepEqual(db.snapshot(), before, '405 must leave the table unchanged');
    assert.deepEqual(logs, [], '405 is an expected error and must not be logged');
  }, { runs: RUNS });
});

// Distinctive markers planted in the failing db's Error so leaks are easy to spot.
const STACK_MARKER = 'LEAKCHECK_STACK_FRAME_7f3a';
const STACK_FILE = '/var/task/node_modules/secret-internal/leakcheck.mjs';

/** Error whose message and stack carry distinctive markers. */
function markedError(rng) {
  const err = new Error(`db failure ${genString(rng, { min: 0, max: 8, alphabet: [...'abcdef0123456789'] })}`);
  err.stack = [
    `Error: ${err.message}`,
    `    at ${STACK_MARKER} (${STACK_FILE}:12:34)`,
    `    at async Runtime.handler (${STACK_FILE}:56:7)`,
  ].join('\n');
  return err;
}

/**
 * Leakage scenario: a genScenario event that always carries a bearer token (header name
 * in any case) and, most of the time, a failing db that rejects with a marked Error.
 */
const genLeakScenario = (rng) => {
  const s = genScenario(rng);
  const token = genToken(rng);
  const authValue = `Bearer ${token}`;
  const event = s.event && typeof s.event === 'object' ? s.event : {};
  const headerName = rng.pick(['Authorization', 'authorization', 'AUTHORIZATION']);
  event.headers = { ...(event.headers || {}), [headerName]: authValue };
  if (rng.bool()) event.multiValueHeaders = { [headerName]: [authValue] };
  const err = markedError(rng);
  const fail = rng.bool(0.7) ? err : s.fail;
  return { ...s, event, token, authValue, err, fail };
};

test('Feature: hr-demo-backend, Property 19: Errors never leak tokens or stack traces', async () => {
  // **Validates: Requirements 15.4**
  let failed500 = 0;
  await forAll(genLeakScenario, async ({ entity, items, fail, event, token, authValue, err }) => {
    const { handler } = makeHandler(entity, { items, fail });
    const { result: res, logs } = await withCapturedConsole(() => handler(event));
    assertCors(res);
    if (res.statusCode === 500) failed500++;

    const outputs = [String(res.body ?? ''), ...logs];
    for (const text of outputs) {
      assert.ok(!text.includes(token), `token leaked: ${text}`);
      assert.ok(!text.includes(authValue), `Authorization value leaked: ${text}`);
      assert.ok(!text.includes(STACK_MARKER), `stack frame leaked: ${text}`);
      assert.ok(!text.includes(STACK_FILE), `stack file path leaked: ${text}`);
      assert.ok(!text.includes(err.stack), `err.stack leaked: ${text}`);
      assert.doesNotMatch(text, /\n\s+at\s/, `stack-trace-like text leaked: ${text}`);
    }
  }, { runs: RUNS });

  // Guard against a generator that never reaches the internal-failure path.
  assert.ok(failed500 > 0, 'generator never produced a 500 response');
});

test('Feature: hr-demo-backend, unit: unexpected db error returns generic 500 and is logged', async () => {
  // **Validates: Requirements 15.3**
  const entity = ENTITIES.find((e) => e.key === 'employees') ?? ENTITIES[0];
  const rng = createRng(1);
  const stored = genStoredItem(entity)(rng);
  const id = stored[entity.idField];
  const body = JSON.stringify(genValidBody(entity)(rng));
  const item = `${entity.basePath}/{${entity.idField}}`;

  const cases = [
    ['list', { httpMethod: 'GET', resource: entity.basePath }],
    ['get', { httpMethod: 'GET', resource: item, pathParameters: { [entity.idField]: id } }],
    ['create', { httpMethod: 'POST', resource: entity.basePath, body }],
    ['update', { httpMethod: 'PUT', resource: item, pathParameters: { [entity.idField]: id }, body }],
    ['delete', { httpMethod: 'DELETE', resource: item, pathParameters: { [entity.idField]: id } }],
  ];

  for (const [op, event] of cases) {
    const { handler } = makeHandler(entity, { items: [stored], fail: 'simulated db outage' });
    const { result: res, logs } = await withCapturedConsole(() => handler(event));

    assert.equal(res.statusCode, 500, `${op}: expected 500, got ${res.statusCode}`);
    assertCors(res);
    assertErrorBody(res);
    assert.deepEqual(JSON.parse(res.body), { message: 'Internal server error' }, `${op}: body must be generic`);
    assert.ok(!res.body.includes('simulated db outage'), `${op}: internal message leaked into body`);
    assert.deepEqual(logs, ['Error: simulated db outage'], `${op}: expected exactly one log entry`);
  }
});
