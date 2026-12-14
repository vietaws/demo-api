// Balance properties for the time-off Entity_Function (GET /time-off/balance), run
// against Fake_DB through createHandler. Properties 14-15 of the hr-demo-backend design.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHandler, YEARLY_ALLOWANCE } from '../infra/lambda/time-off.mjs';
import { byKey } from '../infra/lambda/entities.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import { forAll, genId, genNonBlankString } from './helpers/prng.mjs';

const RUNS = 100;
const ENTITY = byKey('time-off');

// ---------------------------------------------------------------------------
// Reference day counter (independent of inclusiveDays: plain calendar arithmetic, no Date)

const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const daysInMonth = (y, m) => (m === 2 && isLeap(y) ? 29 : MONTH_DAYS[m - 1]);

/** [y, m, d] for a 'YYYY-MM-DD' string (optionally followed by 'T...'), else null. */
function refParse(value) {
  if (typeof value !== 'string') return null;
  const datePart = value.length > 10 && value[10] === 'T' ? value.slice(0, 10) : value;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
  const [y, m, d] = datePart.split('-').map(Number);
  if (m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
  return [y, m, d];
}

const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function nextDay([y, m, d]) {
  if (d < daysInMonth(y, m)) return [y, m, d + 1];
  if (m < 12) return [y, m + 1, 1];
  return [y + 1, 1, 1];
}

/** Inclusive calendar days from start to end by walking day by day; 0 if invalid or reversed. */
function refDays(start, end) {
  const s = refParse(start);
  const e = refParse(end);
  if (!s || !e || cmp(e, s) < 0) return 0;
  let n = 1;
  for (let cur = s; cmp(cur, e) < 0; cur = nextDay(cur)) n++;
  return n;
}

/** Reference balance: what GET /time-off/balance must return for `items` and `employeeId`. */
function refBalance(items, employeeId) {
  const filtered = typeof employeeId === 'string' && employeeId !== '';
  const used = {};
  for (const type of Object.keys(YEARLY_ALLOWANCE)) used[type] = 0;
  for (const item of items) {
    if (item.status !== 'approved') continue;
    if (filtered && item.employee_id !== employeeId) continue;
    if (typeof item.type !== 'string' || item.type === '') continue;
    used[item.type] = (used[item.type] ?? 0) + refDays(item.start_date, item.end_date);
  }
  const out = {};
  for (const [type, days] of Object.entries(used)) {
    const allowance = Object.hasOwn(YEARLY_ALLOWANCE, type) ? YEARLY_ALLOWANCE[type] : 0;
    out[type] = { allowance, used: days, remaining: allowance - days };
  }
  if (filtered) out.employee_id = employeeId;
  return out;
}

// ---------------------------------------------------------------------------
// Generators

const pad = (n, w = 2) => String(n).padStart(w, '0');
const fmt = ([y, m, d]) => `${pad(y, 4)}-${pad(m)}-${pad(d)}`;

/** Valid calendar date, any day of the month (so 29-31 and leap days occur). */
function genCalDate(rng) {
  const y = rng.pick([2023, 2024, 2025, 2100, 2000]);
  const m = rng.int(1, 12);
  return [y, m, rng.int(1, daysInMonth(y, m))];
}

/** Add `n` days by walking forward (crosses month and year ends). */
function addDays(date, n) {
  let cur = date;
  for (let i = 0; i < n; i++) cur = nextDay(cur);
  return cur;
}

const INVALID_DATES = ['', 'not-a-date', '2025-02-30', '2025-13-01', '2025-1-5', '2023-02-29', '2025/03/01'];

/** start_date/end_date pair: mostly valid ranges, sometimes reversed or invalid. */
function genRange(rng) {
  const start = genCalDate(rng);
  const end = addDays(start, rng.pick([0, 0, 1, rng.int(2, 10), rng.int(11, 70)]));
  const asText = (d) => (rng.bool(0.15) ? `${fmt(d)}T${pad(rng.int(0, 23))}:00:00Z` : fmt(d));
  switch (rng.int(0, 9)) {
    case 0: return { start_date: fmt(end), end_date: fmt(start) }; // reversed (0 if span > 0)
    case 1: return { start_date: rng.pick(INVALID_DATES), end_date: fmt(end) };
    case 2: return { start_date: fmt(start), end_date: rng.pick(INVALID_DATES) };
    default: return { start_date: asText(start), end_date: asText(end) };
  }
}

const TYPES = [...Object.keys(YEARLY_ALLOWANCE), 'vacation', 'unpaid'];
const STATUSES = ['approved', 'approved', 'approved', 'pending', 'rejected', 'cancelled', 'Approved'];

/** One stored time-off item with the given ID, drawing employee_id from `employees`. */
function genItem(rng, id, employees) {
  const item = { [ENTITY.idField]: id, ...genRange(rng), reason: genNonBlankString(rng, { max: 12 }) };
  if (!rng.bool(0.05)) item.type = rng.pick(TYPES);
  if (!rng.bool(0.05)) item.status = rng.pick(STATUSES);
  if (rng.bool(0.8)) item.employee_id = rng.pick(employees);
  return item;
}

/** Table contents, an optional employee_id query value, and a scan page size. */
function genScenario(rng) {
  const employees = Array.from({ length: rng.int(1, 4) }, () => genId(rng, 'EMP-'));
  const size = rng.int(0, 25);
  const ids = new Set();
  while (ids.size < size) ids.add(genId(rng, ENTITY.idPrefix));
  const items = [...ids].map((id) => genItem(rng, id, employees));
  const query = rng.pick([
    () => null, // no query string at all
    () => ({}),
    () => ({ employee_id: '' }), // empty: no filter
    () => ({ employee_id: rng.pick(employees) }),
    () => ({ employee_id: rng.pick(employees) }),
    () => ({ employee_id: genId(rng, 'EMP-') }), // likely matches nothing
  ])();
  return { items, query, pageSize: rng.int(1, 30) };
}

// ---------------------------------------------------------------------------
// Shared helpers

/** Cap every scan page at `pageSize` items so the handler must follow lastKey. */
function withScanPageSize(db, pageSize) {
  return {
    ...db,
    scan: ({ limit, startKey } = {}) =>
      db.scan({ limit: Math.min(limit ?? pageSize, pageSize), startKey }),
  };
}

function balanceEvent(query) {
  return {
    httpMethod: 'GET',
    resource: '/time-off/balance',
    path: '/time-off/balance',
    queryStringParameters: query,
    pathParameters: null,
    body: null,
  };
}

/** Run GET /time-off/balance over `items`; returns { statusCode, body } with body parsed. */
async function getBalance(items, query, pageSize) {
  const db = withScanPageSize(createFakeDb({ idField: ENTITY.idField, items }), pageSize);
  const res = await createHandler(db)(balanceEvent(query));
  return { statusCode: res.statusCode, body: JSON.parse(res.body) };
}

// ---------------------------------------------------------------------------
// Reference counter sanity checks (so Property 14 compares against a correct oracle)

test('reference day counter: known spans', () => {
  assert.equal(refDays('2025-03-10', '2025-03-10'), 1);
  assert.equal(refDays('2025-03-10', '2025-03-14'), 5);
  assert.equal(refDays('2024-02-28', '2024-03-01'), 3); // leap year
  assert.equal(refDays('2025-02-28', '2025-03-01'), 2);
  assert.equal(refDays('2024-12-30', '2025-01-02'), 4);
  assert.equal(refDays('2025-03-14', '2025-03-10'), 0);
  assert.equal(refDays('2025-02-30', '2025-03-01'), 0);
  assert.equal(refDays('2025-03-10T09:00:00Z', '2025-03-11'), 2);
});

// ---------------------------------------------------------------------------
// Property 14

test('Feature: hr-demo-backend, Property 14: Balance equals the reference computation', async () => {
  await forAll(genScenario, async ({ items, query, pageSize }) => {
    const { statusCode, body } = await getBalance(items, query, pageSize);
    assert.equal(statusCode, 200);
    assert.deepEqual(body, refBalance(items, query?.employee_id));
    for (const [key, entry] of Object.entries(body)) {
      if (key === 'employee_id') continue;
      assert.equal(entry.remaining, entry.allowance - entry.used);
    }
  }, { runs: RUNS });
});

// ---------------------------------------------------------------------------
// Property 15

const NON_APPROVED = ['pending', 'rejected', 'cancelled', 'Approved', 'APPROVED', ' approved', ''];

/** An item that is never approved: any type/dates/employee_id, status other than 'approved' or missing. */
function genNonApprovedItem(rng, id, employees) {
  const item = genItem(rng, id, [...employees, genId(rng, 'EMP-')]);
  if (rng.bool(0.2)) delete item.status;
  else item.status = rng.pick(NON_APPROVED);
  if (rng.bool(0.2)) item.type = genNonBlankString(rng, { max: 10 }); // unknown types too
  return item;
}

test('Feature: hr-demo-backend, Property 15: Non-approved items do not change the balance', async () => {
  const gen = (rng) => {
    const scenario = genScenario(rng);
    const employees = [...new Set(scenario.items.map((i) => i.employee_id).filter(Boolean))];
    if (employees.length === 0) employees.push(genId(rng, 'EMP-'));
    if (typeof scenario.query?.employee_id === 'string' && scenario.query.employee_id !== '') {
      employees.push(scenario.query.employee_id); // so extras can match the filter
    }
    const ids = new Set(scenario.items.map((i) => i[ENTITY.idField]));
    const extras = [];
    const count = rng.int(1, 10);
    while (extras.length < count) {
      const id = genId(rng, ENTITY.idPrefix);
      if (ids.has(id)) continue;
      ids.add(id);
      extras.push(genNonApprovedItem(rng, id, employees));
    }
    // Interleave extras at random positions so they land on different scan pages.
    const augmented = [...scenario.items];
    for (const extra of extras) augmented.splice(rng.int(0, augmented.length), 0, extra);
    return { ...scenario, augmented };
  };

  await forAll(gen, async ({ items, augmented, query, pageSize }) => {
    const before = await getBalance(items, query, pageSize);
    const after = await getBalance(augmented, query, pageSize);
    assert.equal(before.statusCode, 200);
    assert.equal(after.statusCode, 200);
    assert.deepEqual(after.body, before.body);
  }, { runs: RUNS });
});
