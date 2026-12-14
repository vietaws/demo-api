import { test } from 'node:test';
import assert from 'node:assert/strict';

import { errorText } from '../js/ui/banner.js';
import { countLabel, createTabState, columnsFor } from '../js/ui/table.js';
import { entityByKey } from '../js/entities.js';

test('errorText: network kind names the origin and CORS', () => {
  assert.equal(
    errorText({ kind: 'network', path: 'employees' }, 'http://localhost:8000'),
    'Could not reach the API from http://localhost:8000. API Gateway may not allow CORS for this origin.',
  );
});

test('errorText: status, path, and body message', () => {
  assert.equal(
    errorText({ kind: 'forbidden', status: 403, path: 'tickets', bodyMessage: 'User is not authorized' }),
    'GET /tickets failed (403): User is not authorized',
  );
  assert.equal(errorText({ kind: 'server', status: 502, path: 'emails' }), 'GET /emails failed (502)');
});

test('errorText: unknown error has a generic message', () => {
  assert.equal(errorText(new Error('boom')), 'Something went wrong. Try again.');
});

test('countLabel: loaded of total when total exists', () => {
  assert.equal(countLabel(20, 57), '20 of 57');
  assert.equal(countLabel(0, 0), '0 of 0');
  assert.equal(countLabel(1), '1 item');
  assert.equal(countLabel(3), '3 items');
});

test('createTabState returns independent states', () => {
  const a = createTabState();
  const b = createTabState();
  a.items.push({});
  a.marks.added.add('x');
  assert.equal(b.items.length, 0);
  assert.equal(b.marks.added.size, 0);
  assert.equal(a.loaded, false);
  assert.equal(a.page, 1);
});

test('columnsFor: ID first, preferred next, at most 7', () => {
  const items = [{ a: 1, b: 2, c: 3, d: 4, email: 'x', employee_id: 'e1', first_name: 'A', last_name: 'B', extra: 9 }];
  const cols = columnsFor(items, 'employee_id', entityByKey('employees'));
  assert.equal(cols.length, 7);
  assert.deepEqual(cols.slice(0, 4), ['employee_id', 'first_name', 'last_name', 'email']);
});
