import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ENTITIES, entityByKey } from '../js/entities.js';

// Requirement 7.1
const EXPECTED = [
  ['employees', 'Employees', '/employees'],
  ['job-listings', 'Job listings', '/job-listings'],
  ['time-off', 'Time off', '/time-off'],
  ['tickets', 'Tickets', '/tickets'],
  ['emails', 'Emails', '/emails'],
  ['calendar', 'Calendar', '/calendar/events'],
];

test('six entities in the required order with labels and list paths', () => {
  assert.deepEqual(ENTITIES.map((e) => [e.key, e.label, e.listPath]), EXPECTED);
});

test('entity keys and list paths are unique', () => {
  assert.equal(new Set(ENTITIES.map((e) => e.key)).size, ENTITIES.length);
  assert.equal(new Set(ENTITIES.map((e) => e.listPath)).size, ENTITIES.length);
});

test('every detailPath extends the listPath and contains {idParam}', () => {
  for (const e of ENTITIES) {
    assert.ok(e.idParam, `${e.key} has idParam`);
    assert.ok(e.detailPath.includes(`{${e.idParam}}`), `${e.key} detailPath`);
    assert.equal(e.detailPath, `${e.listPath}/{${e.idParam}}`);
    assert.ok(Array.isArray(e.preferredColumns));
  }
});

test('only Employees is paginated and only Time off has a balance path', () => {
  assert.deepEqual(ENTITIES.filter((e) => e.paginated).map((e) => e.key), ['employees']);
  assert.deepEqual(
    ENTITIES.filter((e) => e.balancePath).map((e) => [e.key, e.balancePath]),
    [['time-off', '/time-off/balance']],
  );
});

test('entityByKey returns the matching entity', () => {
  for (const e of ENTITIES) assert.equal(entityByKey(e.key), e);
});

test('entityByKey falls back to Employees for unknown keys (Requirement 7.5)', () => {
  for (const key of ['nope', '', undefined, null, 'EMPLOYEES', '#tickets']) {
    assert.equal(entityByKey(key).key, 'employees', String(key));
  }
});

test('the registry is frozen', () => {
  assert.ok(Object.isFrozen(ENTITIES));
  assert.ok(ENTITIES.every((e) => Object.isFrozen(e) && Object.isFrozen(e.preferredColumns)));
});
