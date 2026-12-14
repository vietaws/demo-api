// List and get properties for the CRUD core (createCrudHandler), run against Fake_DB.
// Properties 2-6 of the hr-demo-backend design live here; each is one property test.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createCrudHandler, encodeToken } from '../infra/lambda/lib/crud.mjs';
import { ENTITIES } from '../infra/lambda/entities.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import { createRng, forAll, genId, genJsonObject, genString, genValidBody } from './helpers/prng.mjs';

const RUNS = 100;
const PAGINATED = new Set(['employees']);
const NON_PAGINATED = ENTITIES.filter((e) => !PAGINATED.has(e.key));

// ---------------------------------------------------------------------------
// Shared helpers (later list/get properties reuse these)

/** Stored item for `entity`: a valid body plus random extra fields and a unique ID. */
function genStoredItem(entity, id) {
  const body = genValidBody(entity);
  return (rng) => ({ ...genJsonObject(rng, 1), ...body(rng), [entity.idField]: id });
}

/** Table contents for `entity`: `min`-`max` items with distinct IDs. */
function genTable(entity, { min = 0, max = 30 } = {}) {
  return (rng) => {
    const size = rng.int(min, max);
    const ids = new Set();
    while (ids.size < size) ids.add(genId(rng, entity.idPrefix));
    return [...ids].map((id) => genStoredItem(entity, id)(rng));
  };
}

/**
 * Wrap a db so every scan page holds at most `pageSize` items, like DynamoDB's 1 MB
 * page cap. The CRUD core must follow `lastKey` until the scan is done.
 */
function withScanPageSize(db, pageSize) {
  return {
    ...db,
    scan: ({ limit, startKey } = {}) =>
      db.scan({ limit: Math.min(limit ?? pageSize, pageSize), startKey }),
  };
}

/** GET {basePath} proxy event. */
function listEvent(entity, query) {
  return {
    httpMethod: 'GET',
    resource: entity.basePath,
    path: entity.basePath,
    queryStringParameters: query ?? null,
    pathParameters: null,
    body: null,
  };
}

/** Sort items by ID so item sets compare with deepEqual regardless of order. */
const byId = (idField) => (items) =>
  [...items].sort((a, b) => (a[idField] < b[idField] ? -1 : a[idField] > b[idField] ? 1 : 0));

// ---------------------------------------------------------------------------
// Property 2

// Feature: hr-demo-backend, Property 2: List returns every stored item under the list key
// Covers the non-paginated entities, as the property states; employees pagination is
// Property 3. Scan pages are capped at a random size so multi-page scans are exercised.
// **Validates: Requirements 9.1**
test('Feature: hr-demo-backend, Property 2: List returns every stored item under the list key', async () => {
  const gen = (rng) => {
    const entity = rng.pick(NON_PAGINATED);
    return {
      entityKey: entity.key,
      items: genTable(entity)(rng),
      pageSize: rng.bool(0.3) ? null : rng.int(1, 10),
    };
  };

  await forAll(
    gen,
    async ({ entityKey, items, pageSize }) => {
      const entity = ENTITIES.find((e) => e.key === entityKey);
      const fake = createFakeDb({ idField: entity.idField, items });
      const db = pageSize ? withScanPageSize(fake, pageSize) : fake;
      const handler = createCrudHandler(entity, db);

      const res = await handler(listEvent(entity));

      assert.equal(res.statusCode, 200);
      const body = JSON.parse(res.body);
      assert.ok(Array.isArray(body[entity.listKey]), `body has no array under ${entity.listKey}`);
      const sort = byId(entity.idField);
      assert.deepEqual(sort(body[entity.listKey]), sort(fake.snapshot()));
      assert.deepEqual(sort(body[entity.listKey]), sort(items));
    },
    { runs: RUNS },
  );
});

// ---------------------------------------------------------------------------
// Property 3

// Feature: hr-demo-backend, Property 3: Pagination completeness and bounds (employees)
// Page sizes cover the full 1-100 range but lean small so tables span many pages; scan
// pages are sometimes capped so a single API page needs several scan calls.
// **Validates: Requirements 9.2, 9.3, 9.5, 9.6, 9.7**
test('Feature: hr-demo-backend, Property 3: Pagination completeness and bounds (employees)', async () => {
  const entity = ENTITIES.find((e) => e.key === 'employees');
  const gen = (rng) => ({
    items: genTable(entity, { min: 0, max: 60 })(rng),
    limit: rng.bool(0.7) ? rng.int(1, 15) : rng.int(1, 100),
    scanPageSize: rng.bool(0.4) ? null : rng.int(1, 10),
  });

  await forAll(
    gen,
    async ({ items, limit, scanPageSize }) => {
      const fake = createFakeDb({ idField: entity.idField, items });
      const db = scanPageSize ? withScanPageSize(fake, scanPageSize) : fake;
      const handler = createCrudHandler(entity, db);

      const seen = [];
      let token;
      let pages = 0;
      do {
        const query = { limit: String(limit) };
        if (token !== undefined) query.next_token = token;
        const res = await handler(listEvent(entity, query));
        assert.equal(res.statusCode, 200, `page ${pages + 1}: ${res.body}`);
        const body = JSON.parse(res.body);
        const page = body[entity.listKey];
        assert.ok(Array.isArray(page), `body has no array under ${entity.listKey}`);
        assert.ok(page.length <= limit, `page holds ${page.length} items, limit ${limit}`);
        if (pages === 0) assert.equal(body.total_count, items.length);
        seen.push(...page);
        pages += 1;

        const remaining = items.length - seen.length;
        if (remaining > 0) {
          assert.equal(typeof body.next_token, 'string', `${remaining} items remain but no next_token`);
        } else {
          assert.equal(body.next_token, undefined, 'next_token present on the last page');
        }
        token = body.next_token;
        assert.ok(pages <= items.length + 1, 'pagination did not terminate');
      } while (token !== undefined);

      const ids = seen.map((it) => it[entity.idField]);
      assert.equal(new Set(ids).size, ids.length, 'duplicate items across pages');
      const sort = byId(entity.idField);
      assert.deepEqual(sort(seen), sort(items));
    },
    { runs: RUNS },
  );
});

// ---------------------------------------------------------------------------
// Property 4

const BASE64URL_CHARS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'];

/** Reference check for a valid `limit`: a digit string whose value is 1-100. */
const isValidLimit = (s) => /^[0-9]+$/.test(s) && Number(s) >= 1 && Number(s) <= 100;

/** `limit` that is not an integer from 1 to 100. */
function genInvalidLimit(rng) {
  const candidates = [
    () => '',
    () => '0',
    () => String(rng.int(101, 1e6)),
    () => String(-rng.int(1, 100)),
    () => `${rng.int(0, 100)}.${rng.int(1, 9)}`,
    () => `${rng.int(1, 100)}${rng.pick([' ', 'a', 'e2', '.0', '%20'])}`,
    () => `${rng.pick([' ', '+', '-', '0x', 'a'])}${rng.int(1, 100)}`,
    () => rng.pick(['abc', 'NaN', 'Infinity', 'null', 'true', '1e2', '١٢', '５']),
    () => genString(rng, { min: 1, max: 8 }),
  ];
  for (;;) {
    const s = rng.pick(candidates)();
    if (!isValidLimit(s)) return s;
  }
}

/** `next_token` that does not base64url-decode to a key object with an employee_id. */
function genInvalidToken(rng, idField) {
  const b64 = (text) => Buffer.from(text, 'utf8').toString('base64url');
  const kinds = [
    // Contains a character outside the base64url alphabet (or is empty).
    () => {
      const s = genString(rng, { min: 0, max: 12, alphabet: BASE64URL_CHARS });
      const bad = rng.pick(['=', '+', '/', '.', ' ', '%', '!', 'é', '🙂', '\n']);
      const at = rng.int(0, s.length);
      return rng.bool(0.1) ? '' : s.slice(0, at) + bad + s.slice(at);
    },
    // Valid base64url, but the decoded text is not JSON ('@' never starts JSON).
    () => b64(`@${genString(rng, { min: 0, max: 12 })}`),
    // JSON, but not a plain object.
    () => b64(JSON.stringify(rng.pick([
      null, true, rng.int(-1e6, 1e6), genString(rng), [], [{ [idField]: genId(rng, 'EMP-') }],
    ]))),
    // Plain object without a non-empty string ID.
    () => {
      const obj = genJsonObject(rng, 1);
      delete obj[idField];
      if (rng.bool(0.7)) obj[idField] = rng.pick(['', null, rng.int(0, 999), true, [], {}]);
      return encodeToken(obj);
    },
  ];
  return rng.pick(kinds)();
}

// Feature: hr-demo-backend, Property 4: Invalid list parameters are rejected
// Each run sends an invalid limit, an invalid next_token, or both; the other parameter is
// absent or valid, so the 400 can only come from the invalid one.
// **Validates: Requirements 9.8**
test('Feature: hr-demo-backend, Property 4: Invalid list parameters are rejected', async () => {
  const entity = ENTITIES.find((e) => e.key === 'employees');
  const gen = (rng) => {
    const items = genTable(entity, { min: 0, max: 10 })(rng);
    const mode = rng.pick(['limit', 'token', 'both']);
    const query = {};
    if (mode !== 'token') query.limit = genInvalidLimit(rng);
    else if (rng.bool()) query.limit = String(rng.int(1, 100));
    if (mode !== 'limit') query.next_token = genInvalidToken(rng, entity.idField);
    else if (rng.bool()) query.next_token = encodeToken({ [entity.idField]: genId(rng, entity.idPrefix) });
    return { items, query };
  };

  await forAll(
    gen,
    async ({ items, query }) => {
      const db = createFakeDb({ idField: entity.idField, items });
      const before = db.snapshot();
      const handler = createCrudHandler(entity, db);

      const res = await handler(listEvent(entity, query));

      assert.equal(res.statusCode, 400, `query ${JSON.stringify(query)}: ${res.body}`);
      const body = JSON.parse(res.body);
      assert.equal(typeof body.message, 'string');
      assert.ok(body.message.length > 0, 'empty Error_Body message');
      assert.deepEqual(db.snapshot(), before, 'table changed on a rejected list');
    },
    { runs: RUNS },
  );
});

// ---------------------------------------------------------------------------
// Property 5

/** GET {basePath}/{id} proxy event. */
function getEvent(entity, id) {
  return {
    httpMethod: 'GET',
    resource: `${entity.basePath}/{${entity.idField}}`,
    path: `${entity.basePath}/${encodeURIComponent(id)}`,
    queryStringParameters: null,
    pathParameters: { [entity.idField]: id },
    body: null,
  };
}

// Feature: hr-demo-backend, Property 5: Get missing item is 404
// Covers all six entities. The requested ID is absent from the table: usually a
// well-formed ID with the entity's prefix (sometimes a near-miss of a stored ID), at
// times an arbitrary string.
// **Validates: Requirements 9.10**
test('Feature: hr-demo-backend, Property 5: Get missing item is 404', async () => {
  const { CORS } = await import('../infra/lambda/lib/http.mjs');
  const gen = (rng) => {
    const entity = rng.pick(ENTITIES);
    const items = genTable(entity, { min: 0, max: 15 })(rng);
    const stored = new Set(items.map((it) => it[entity.idField]));
    let id;
    do {
      const kind = rng.int(0, 2);
      if (kind === 0 || items.length === 0) id = genId(rng, entity.idPrefix);
      else if (kind === 1) id = `${rng.pick(items)[entity.idField]}${rng.pick(['0', 'x', '-1'])}`;
      else id = genString(rng, { min: 1, max: 16 });
    } while (stored.has(id));
    return { entityKey: entity.key, items, id };
  };

  await forAll(
    gen,
    async ({ entityKey, items, id }) => {
      const entity = ENTITIES.find((e) => e.key === entityKey);
      const db = createFakeDb({ idField: entity.idField, items });
      const before = db.snapshot();
      const handler = createCrudHandler(entity, db);

      const res = await handler(getEvent(entity, id));

      assert.equal(res.statusCode, 404, `${entity.key} id ${JSON.stringify(id)}: ${res.body}`);
      for (const [k, v] of Object.entries(CORS)) assert.equal(res.headers?.[k], v, `CORS header ${k}`);
      const body = JSON.parse(res.body);
      assert.equal(typeof body.message, 'string');
      assert.ok(body.message.length > 0, 'empty Error_Body message');
      assert.deepEqual(db.snapshot(), before, 'table changed on a get');
    },
    { runs: RUNS },
  );
});

// ---------------------------------------------------------------------------
// Unit: default page size

// Seeds 73 employees with a fixed seed so the table is identical on every run.
// **Validates: Requirements 9.4**
test('GET /employees without limit returns 50 items and a next_token', async () => {
  const entity = ENTITIES.find((e) => e.key === 'employees');
  const SEEDED = 73;
  const items = genTable(entity, { min: SEEDED, max: SEEDED })(createRng(20240611));
  assert.equal(items.length, SEEDED);
  const handler = createCrudHandler(entity, createFakeDb({ idField: entity.idField, items }));

  const res = await handler(listEvent(entity));

  assert.equal(res.statusCode, 200, res.body);
  const body = JSON.parse(res.body);
  assert.equal(body[entity.listKey].length, 50);
  assert.equal(typeof body.next_token, 'string');
  assert.ok(body.next_token.length > 0, 'empty next_token');
  assert.equal(body.total_count, SEEDED);
});
