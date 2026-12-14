// DDB_Converter tests (infra/scripts/ddb-json.mjs): request batching, attribute-value
// round trips, and the CLI. Pure functions are exercised directly; no AWS calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BATCH_SIZE,
  toAttr,
  fromAttr,
  putRequests,
  deleteRequests,
} from '../infra/scripts/ddb-json.mjs';
import { forAll, genJsonObject, genJsonValue, genId } from './helpers/prng.mjs';

const RUNS = 100;
const MAX_ITEMS = 120;
// Sizes around batch boundaries are picked more often than a uniform draw would.
const BOUNDARY_SIZES = [0, 1, 24, 25, 26, 49, 50, 51, 75, 100, MAX_ITEMS];
const TABLE_CHARS = [...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.-'];

const genSize = (rng) => (rng.bool(0.4) ? rng.pick(BOUNDARY_SIZES) : rng.int(0, MAX_ITEMS));
const genTable = (rng) => `hr-demo-${genId(rng)}${rng.bool() ? `-${rng.pick(TABLE_CHARS)}` : ''}`;

/** Key in DynamoDB attribute-value format, e.g. {"employee_id":{"S":"EMP-1"}}. */
function genKey(rng, keyName) {
  return { [keyName]: rng.bool(0.8) ? { S: genId(rng, 'K-') } : { N: String(rng.int(1, 1e6)) } };
}

/**
 * Shared batching checks: every document has exactly one table entry holding 1..25
 * requests, the document count is ceil(n / 25), and the concatenated requests,
 * mapped back through `unwrap`, equal the inputs in order.
 */
function assertBatches(docs, table, inputs, unwrap) {
  assert.ok(Array.isArray(docs), 'output must be an array of request documents');
  assert.equal(docs.length, Math.ceil(inputs.length / BATCH_SIZE));
  const all = [];
  for (const doc of docs) {
    assert.deepEqual(Object.keys(doc), ['RequestItems']);
    assert.deepEqual(Object.keys(doc.RequestItems), [table]);
    const entries = doc.RequestItems[table];
    assert.ok(Array.isArray(entries));
    assert.ok(entries.length >= 1 && entries.length <= BATCH_SIZE, `batch size ${entries.length}`);
    // Each document must survive serialization, since the CLI prints JSON lines.
    assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);
    all.push(...entries.map(unwrap));
  }
  assert.deepEqual(all, inputs);
}

// ---------------------------------------------------------------------------
// Property 20

test('Feature: hr-demo-backend, Property 20: Converter batches cover all items at most 25 per request', async (t) => {
  assert.equal(BATCH_SIZE, 25);

  await t.test('put mode', () =>
    forAll(
      (rng) => ({
        table: genTable(rng),
        items: Array.from({ length: genSize(rng) }, () => genJsonObject(rng)),
      }),
      ({ table, items }) => {
        const docs = putRequests(items, table);
        assertBatches(docs, table, items, (entry) => {
          assert.deepEqual(Object.keys(entry), ['PutRequest']);
          assert.deepEqual(Object.keys(entry.PutRequest), ['Item']);
          return fromAttr({ M: entry.PutRequest.Item });
        });
      },
      { runs: RUNS },
    ));

  await t.test('delete mode', () =>
    forAll(
      (rng) => {
        const keyName = rng.pick(['id', 'employee_id', 'listing_id', 'ticket_id', 'event_id']);
        return {
          table: genTable(rng),
          keys: Array.from({ length: genSize(rng) }, () => genKey(rng, keyName)),
        };
      },
      ({ table, keys }) => {
        const docs = deleteRequests(keys, table);
        assertBatches(docs, table, keys, (entry) => {
          assert.deepEqual(Object.keys(entry), ['DeleteRequest']);
          assert.deepEqual(Object.keys(entry.DeleteRequest), ['Key']);
          return entry.DeleteRequest.Key;
        });
      },
      { runs: RUNS },
    ));

  await t.test('empty input emits no documents', () => {
    assert.deepEqual(putRequests([], 'hr-demo-employees'), []);
    assert.deepEqual(deleteRequests([], 'hr-demo-employees'), []);
  });
});

// ---------------------------------------------------------------------------
// Property 21

/**
 * Walk `value` and its attribute value `attr` together, checking that each level
 * carries exactly one type tag matching the JS type, and that N holds a string.
 */
function assertAttrShape(value, attr) {
  assert.ok(attr && typeof attr === 'object' && !Array.isArray(attr), 'attribute value must be an object');
  const tags = Object.keys(attr);
  assert.equal(tags.length, 1, `expected one type tag, got ${tags.join(',')}`);
  const [tag] = tags;
  if (value === null) {
    assert.deepEqual(attr, { NULL: true });
  } else if (typeof value === 'string') {
    assert.equal(tag, 'S');
    assert.equal(attr.S, value);
  } else if (typeof value === 'number') {
    assert.equal(tag, 'N');
    assert.equal(typeof attr.N, 'string', 'N must be a string');
    assert.equal(Number(attr.N), value);
  } else if (typeof value === 'boolean') {
    assert.equal(tag, 'BOOL');
    assert.equal(attr.BOOL, value);
  } else if (Array.isArray(value)) {
    assert.equal(tag, 'L');
    assert.ok(Array.isArray(attr.L));
    assert.equal(attr.L.length, value.length);
    value.forEach((v, i) => assertAttrShape(v, attr.L[i]));
  } else {
    assert.equal(tag, 'M');
    assert.deepEqual(Object.keys(attr.M), Object.keys(value));
    for (const [k, v] of Object.entries(value)) assertAttrShape(v, attr.M[k]);
  }
}

test('Feature: hr-demo-backend, Property 21: Attribute-value conversion round-trips', async (t) => {
  await t.test('any JSON value', () =>
    forAll(
      (rng) => genJsonValue(rng, 4),
      (value) => {
        const attr = toAttr(value);
        assertAttrShape(value, attr);
        // The attribute value must also survive the JSON text the CLI prints.
        assert.deepEqual(fromAttr(JSON.parse(JSON.stringify(attr))), value);
        assert.deepEqual(fromAttr(attr), value);
      },
      { runs: RUNS },
    ));

  await t.test('plain JSON items', () =>
    forAll(
      (rng) => genJsonObject(rng, 3),
      (item) => {
        const attr = toAttr(item);
        assertAttrShape(item, attr);
        assert.deepEqual(fromAttr(attr), item);
      },
      { runs: RUNS },
    ));

  await t.test('edge values', () => {
    for (const v of ['', 0, -1.5, 1e21, true, false, null, [], {}, [[]], { a: { b: [null, ''] } }]) {
      assertAttrShape(v, toAttr(v));
      assert.deepEqual(fromAttr(toAttr(v)), v);
    }
    assert.deepEqual(toAttr(''), { S: '' });
    assert.deepEqual(toAttr(42), { N: '42' });
  });

  await t.test('non-JSON values are rejected', () => {
    for (const v of [NaN, Infinity, -Infinity, undefined]) {
      assert.throws(() => toAttr(v), TypeError);
    }
    assert.throws(() => toAttr({ a: [1, NaN] }), TypeError);
  });
});

// ---------------------------------------------------------------------------
// CLI (Requirements 20.6, 25.5)

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const CLI = join(REPO_ROOT, 'infra', 'scripts', 'ddb-json.mjs');
const EMPLOYEES_SEED = join(REPO_ROOT, 'infra', 'seed', 'employees.json');

/** Run the converter CLI; returns { status, stdout, stderr }. */
function runCli(args, input) {
  const res = spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO_ROOT,
    input: input ?? '',
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(res.error, undefined, `spawn failed: ${res.error}`);
  return res;
}

/** Parse stdout as one request document per line and check each batch shape. */
function parseDocs(stdout, table) {
  const lines = stdout.split('\n').filter((l) => l !== '');
  return lines.map((line) => {
    const doc = JSON.parse(line);
    assert.deepEqual(Object.keys(doc), ['RequestItems']);
    assert.deepEqual(Object.keys(doc.RequestItems), [table]);
    const entries = doc.RequestItems[table];
    assert.ok(Array.isArray(entries));
    assert.ok(entries.length >= 1 && entries.length <= BATCH_SIZE, `batch size ${entries.length}`);
    return entries;
  });
}

function assertCliError(res, pattern) {
  assert.notEqual(res.status, 0, 'expected a non-zero exit');
  assert.equal(res.stdout, '');
  assert.match(res.stderr, /^ddb-json: /);
  if (pattern) assert.match(res.stderr, pattern);
}

test('converter CLI', async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'ddb-json-test-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  await t.test('put with the employees seed file', () => {
    const seed = JSON.parse(readFileSync(EMPLOYEES_SEED, 'utf8'));
    const res = runCli(['put', EMPLOYEES_SEED, 'hr-demo-employees']);
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stderr, '');
    const entries = parseDocs(res.stdout, 'hr-demo-employees').flat();
    assert.equal(entries.length, seed.length);
    entries.forEach((entry, i) => {
      assert.deepEqual(Object.keys(entry), ['PutRequest']);
      assert.equal(typeof entry.PutRequest.Item.employee_id.S, 'string');
      assert.equal(entry.PutRequest.Item.employee_id.S, seed[i].employee_id);
    });
  });

  await t.test('put via stdin splits more than 25 items into several documents', () => {
    const items = Array.from({ length: 60 }, (_, i) => ({ id: `item-${i}`, n: i, ok: i % 2 === 0 }));
    const file = join(tmp, 'many.json');
    writeFileSync(file, JSON.stringify(items));
    const res = runCli(['put', '-', 'tbl'], readFileSync(file, 'utf8'));
    assert.equal(res.status, 0, res.stderr);
    const batches = parseDocs(res.stdout, 'tbl');
    assert.equal(batches.length, Math.ceil(items.length / BATCH_SIZE));
    assert.ok(batches.length >= 2);
    const back = batches.flat().map((e) => fromAttr({ M: e.PutRequest.Item }));
    assert.deepEqual(back, items);
  });

  await t.test('delete with scan output via stdin', () => {
    const scan = {
      Items: Array.from({ length: 30 }, (_, i) => ({
        employee_id: { S: `EMP-${i}` },
        first_name: { S: `Name ${i}` },
      })),
      Count: 30,
      ScannedCount: 30,
    };
    const res = runCli(['delete', '-', 'hr-demo-employees', 'employee_id'], JSON.stringify(scan));
    assert.equal(res.status, 0, res.stderr);
    const batches = parseDocs(res.stdout, 'hr-demo-employees');
    assert.equal(batches.length, 2);
    assert.deepEqual(
      batches.flat(),
      scan.Items.map((item) => ({ DeleteRequest: { Key: { employee_id: item.employee_id } } })),
    );
  });

  await t.test('empty input prints nothing and exits 0', () => {
    const res = runCli(['put', '-', 'tbl'], '');
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout, '');
  });

  await t.test('missing file', () => {
    const missing = join(tmp, 'does-not-exist.json');
    assertCliError(runCli(['put', missing, 'tbl']), /Cannot read input/);
  });

  await t.test('invalid JSON', () => {
    const bad = join(tmp, 'bad.json');
    writeFileSync(bad, '[{"id": "x",');
    assertCliError(runCli(['put', bad, 'tbl']), /Invalid JSON/);
  });

  await t.test('wrong arguments print usage', () => {
    for (const args of [[], ['put'], ['put', EMPLOYEES_SEED], ['delete', '-', 'tbl'], ['frobnicate', '-', 'tbl']]) {
      assertCliError(runCli(args), /Usage:/);
    }
  });
});
