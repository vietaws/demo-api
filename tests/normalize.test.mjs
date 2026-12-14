import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  extractList,
  detectIdField,
  deriveColumns,
  unwrapDetail,
  flattenForDisplay,
  humanizeKey,
} from '../js/normalize.js';

// --- extractList (Requirement 8.1, 8.2, 8.7, 9.4) ---------------------------

test('extractList reads the known list key, total_count and next_token', () => {
  const employees = [{ employee_id: 'E1' }, { employee_id: 'E2' }];
  const out = extractList({ employees, total_count: 42, next_token: 'abc' }, 'employees');
  assert.equal(out.items, employees);
  assert.equal(out.totalCount, 42);
  assert.equal(out.nextToken, 'abc');
});

test('extractList accepts camelCase nextToken and ignores empty tokens', () => {
  assert.equal(extractList({ items: [], nextToken: 'n2' }, 'x').nextToken, 'n2');
  const empty = extractList({ employees: [], next_token: '' }, 'employees');
  assert.equal('nextToken' in empty, false);
  assert.equal('totalCount' in empty, false);
});

test('extractList accepts a bare array response', () => {
  const arr = [{ id: 1 }];
  assert.equal(extractList(arr, 'employees').items, arr);
  assert.equal(extractList(arr).items, arr);
});

test('extractList falls back to the first top-level array ({items:[...]})', () => {
  const items = [{ id: 1 }];
  assert.equal(extractList({ count: 1, items }, undefined).items, items);
});

test('extractList falls back when the listKey is wrong', () => {
  const tickets = [{ ticket_id: 'T1' }];
  assert.equal(extractList({ meta: { page: 1 }, data: tickets }, 'tickets').items, tickets);
});

test('extractList falls back when listKey exists but is not an array', () => {
  const rows = [{ id: 1 }];
  assert.equal(extractList({ tickets: 'n/a', rows }, 'tickets').items, rows);
});

test('extractList returns items null when no array exists', () => {
  assert.equal(extractList({ message: 'ok', count: 0 }, 'tickets').items, null);
});

test('extractList handles null, string and number responses', () => {
  assert.deepEqual(extractList(null, 'employees'), { items: null });
  assert.deepEqual(extractList('hello', 'employees'), { items: null });
  assert.deepEqual(extractList(5, 'employees'), { items: null });
  assert.deepEqual(extractList(undefined, 'employees'), { items: null });
});

// --- detectIdField (Requirement 8.3, 8.6) ----------------------------------

test('detectIdField prefers the entity ID parameter', () => {
  assert.equal(detectIdField([{ id: 1, employee_id: 'E1' }], 'employee_id'), 'employee_id');
});

test('detectIdField falls back to id', () => {
  assert.equal(detectIdField([{ id: 7, manager_id: 'M' }], 'employee_id'), 'id');
});

test('detectIdField falls back to the first *_id key', () => {
  assert.equal(detectIdField([{ name: 'x', ref_id: 'R1', other_id: 'O' }], 'event_id'), 'ref_id');
});

test('detectIdField returns null when nothing matches or the list is empty', () => {
  assert.equal(detectIdField([{ name: 'x', email: 'y' }], 'employee_id'), null);
  assert.equal(detectIdField([], 'employee_id'), null);
  assert.equal(detectIdField(null, 'employee_id'), null);
});

test('detectIdField finds an ID present only in a later item', () => {
  const items = [{ name: 'first' }, { name: 'second', employee_id: 'E2' }];
  assert.equal(detectIdField(items, 'employee_id'), 'employee_id');
  assert.equal(detectIdField([{ name: 'a' }, { id: 3 }], 'x_id'), 'id');
  assert.equal(detectIdField([{ name: 'a' }, { thing_id: 3 }], 'x_id'), 'thing_id');
});

test('detectIdField ignores null and object-valued candidates', () => {
  assert.equal(detectIdField([{ employee_id: null, id: 5 }], 'employee_id'), 'id');
  assert.equal(detectIdField([{ id: { nested: 1 }, ref_id: 'R' }], 'x_id'), 'ref_id');
});

// --- deriveColumns (Requirement 8.4) ---------------------------------------

test('deriveColumns orders ID, then preferred present, then remaining first-seen', () => {
  const items = [
    { zeta: 1, employee_id: 'E1', email: 'a@x', alpha: 2 },
    { first_name: 'A', beta: 3 },
  ];
  const cols = deriveColumns(items, 'employee_id', ['first_name', 'last_name', 'email']);
  assert.deepEqual(cols, ['employee_id', 'first_name', 'email', 'zeta', 'alpha', 'beta']);
});

test('deriveColumns limits to 7 columns by default and honours max', () => {
  const item = {};
  for (let i = 0; i < 12; i++) item[`k${i}`] = i;
  const cols = deriveColumns([item], 'k5', ['k9']);
  assert.equal(cols.length, 7);
  assert.deepEqual(cols, ['k5', 'k9', 'k0', 'k1', 'k2', 'k3', 'k4']);
  assert.deepEqual(deriveColumns([item], 'k0', [], 3), ['k0', 'k1', 'k2']);
});

test('deriveColumns skips keys that are objects in every item but keeps string arrays', () => {
  const items = [
    { id: 1, address: { city: 'A' }, skills: ['js', 'go'], history: [{ a: 1 }] },
    { id: 2, address: null, skills: [], history: [{ a: 2 }] },
  ];
  assert.deepEqual(deriveColumns(items, 'id', ['address']), ['id', 'skills']);
});

test('deriveColumns keeps a key that is an object in only some items', () => {
  const items = [{ id: 1, meta: { a: 1 } }, { id: 2, meta: 'plain' }];
  assert.deepEqual(deriveColumns(items, 'id', []), ['id', 'meta']);
});

test('deriveColumns works without an ID field and with no duplicates', () => {
  const cols = deriveColumns([{ a: 1, b: 2 }], null, ['b', 'b', 'missing']);
  assert.deepEqual(cols, ['b', 'a']);
});

// --- unwrapDetail (Requirement 11.7) ---------------------------------------

test('unwrapDetail unwraps a single object-valued key', () => {
  const inner = { employee_id: 'E1', name: 'A' };
  assert.equal(unwrapDetail({ employee: inner }), inner);
});

test('unwrapDetail leaves multi-key objects unchanged', () => {
  const resp = { employee: { id: 1 }, meta: { v: 1 } };
  assert.equal(unwrapDetail(resp), resp);
});

test('unwrapDetail leaves single-key scalar or array objects unchanged', () => {
  const scalar = { id: 'E1' };
  const arr = { items: [{ id: 1 }] };
  assert.equal(unwrapDetail(scalar), scalar);
  assert.equal(unwrapDetail(arr), arr);
  assert.equal(unwrapDetail(null), null);
  assert.equal(unwrapDetail('x'), 'x');
});

// --- flattenForDisplay (Requirement 11.3, 11.4, 11.5) -----------------------

test('flattenForDisplay classifies field kinds and humanizes labels', () => {
  const obj = {
    first_name: 'Ana',
    salary: null,
    address: { city: 'X' },
    reviews: [{ score: 5 }],
    skills: ['js'],
    tags: [],
  };
  const out = flattenForDisplay(obj);
  assert.deepEqual(
    out.map(({ key, label, kind }) => ({ key, label, kind })),
    [
      { key: 'first_name', label: 'First name', kind: 'scalar' },
      { key: 'salary', label: 'Salary', kind: 'scalar' },
      { key: 'address', label: 'Address', kind: 'object' },
      { key: 'reviews', label: 'Reviews', kind: 'objectArray' },
      { key: 'skills', label: 'Skills', kind: 'scalarArray' },
      { key: 'tags', label: 'Tags', kind: 'scalarArray' },
    ],
  );
  assert.equal(out[2].value, obj.address);
});

test('flattenForDisplay returns [] for non-objects', () => {
  assert.deepEqual(flattenForDisplay(null), []);
  assert.deepEqual(flattenForDisplay([1, 2]), []);
  assert.deepEqual(flattenForDisplay('x'), []);
});

// --- humanizeKey ------------------------------------------------------------

test('humanizeKey converts snake, camel, kebab and acronym keys', () => {
  assert.equal(humanizeKey('start_date'), 'Start date');
  assert.equal(humanizeKey('employeeId'), 'Employee id');
  assert.equal(humanizeKey('employeeID'), 'Employee id');
  assert.equal(humanizeKey('job-title'), 'Job title');
  assert.equal(humanizeKey('  __x__  '), 'X');
  assert.equal(humanizeKey(''), '');
  assert.equal(humanizeKey(undefined), '');
});
