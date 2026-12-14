import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { applyListResult, createTabState, formatClock, lastUpdatedLabel } from '../js/ui/table.js';
import { entityByKey } from '../js/entities.js';

const employees = entityByKey('employees');
const tickets = entityByKey('tickets');
const ids = (set) => [...set].sort();
const T1 = new Date(2024, 0, 2, 9, 5, 7);
const T2 = new Date(2024, 0, 2, 23, 59, 0);

describe('formatClock / lastUpdatedLabel', () => {
  test('24-hour, zero-padded', () => {
    assert.equal(formatClock(T1), '09:05:07');
    assert.equal(formatClock(T2), '23:59:00');
    assert.equal(lastUpdatedLabel(T1), 'Last updated 09:05:07');
  });
  test('before first load', () => {
    assert.equal(lastUpdatedLabel(undefined), 'Not loaded yet');
    assert.equal(lastUpdatedLabel(new Date(NaN)), 'Not loaded yet');
  });
});

describe('applyListResult', () => {
  test('first load produces no marks', () => {
    const s = createTabState();
    applyListResult(s, { tickets: [{ ticket_id: 't1', status: 'open' }] }, tickets, { now: T1 });
    assert.equal(s.loaded, true);
    assert.equal(s.items.length, 1);
    assert.equal(s.idField, 'ticket_id');
    assert.equal(s.marks.added.size, 0);
    assert.equal(s.marks.updated.size, 0);
    assert.equal(s.lastUpdated, T1);
  });

  test('refresh marks new and updated IDs, replaces previous marks, keeps filter and page', () => {
    const s = createTabState();
    applyListResult(s, { tickets: [{ ticket_id: 't1', status: 'open' }, { ticket_id: 't2', status: 'open' }] }, tickets, { now: T1 });
    s.filter = 'open';
    s.page = 3;
    applyListResult(
      s,
      { tickets: [{ ticket_id: 't1', status: 'closed' }, { ticket_id: 't2', status: 'open' }, { ticket_id: 't3' }] },
      tickets,
      { now: T2 },
    );
    assert.deepEqual(ids(s.marks.added), ['t3']);
    assert.deepEqual(ids(s.marks.updated), ['t1']);
    assert.equal(s.filter, 'open');
    assert.equal(s.page, 3); // clamped later by tableView()
    assert.equal(s.lastUpdated, T2);

    // A later refresh with no changes clears the previous marks (Requirement 10.5).
    applyListResult(s, { tickets: s.items.map((i) => ({ ...i })) }, tickets, { now: T2 });
    assert.equal(s.marks.added.size, 0);
    assert.equal(s.marks.updated.size, 0);
  });

  test('refresh of Employees replaces appended pages and updates nextToken/totalCount', () => {
    const s = createTabState();
    applyListResult(s, { employees: [{ employee_id: 'e1' }], next_token: 'p2', total_count: 3 }, employees);
    applyListResult(s, { employees: [{ employee_id: 'e2' }], next_token: 'p3', total_count: 3 }, employees, { append: true });
    assert.equal(s.items.length, 2);
    applyListResult(s, { employees: [{ employee_id: 'e1' }], next_token: 'p2b', total_count: 4 }, employees);
    assert.deepEqual(s.items.map((i) => i.employee_id), ['e1']);
    assert.equal(s.nextToken, 'p2b');
    assert.equal(s.totalCount, 4);
    assert.equal(s.marks.added.size, 0);
  });

  test('append (Load more) keeps existing marks', () => {
    const s = createTabState();
    applyListResult(s, { employees: [{ employee_id: 'e1', a: 1 }], next_token: 'p2' }, employees);
    applyListResult(s, { employees: [{ employee_id: 'e1', a: 2 }, { employee_id: 'e9' }], next_token: 'p2' }, employees);
    const before = s.marks;
    applyListResult(s, { employees: [{ employee_id: 'e5' }] }, employees, { append: true });
    assert.equal(s.marks, before);
    assert.deepEqual(ids(s.marks.added), ['e9']);
    assert.deepEqual(ids(s.marks.updated), ['e1']);
    assert.equal(s.nextToken, undefined);
  });

  test('a previous no-list response gives no marks on the next load', () => {
    const s = createTabState();
    applyListResult(s, { message: 'nothing' }, tickets);
    assert.equal(s.hasList, false);
    applyListResult(s, { tickets: [{ ticket_id: 't1' }] }, tickets);
    assert.equal(s.marks.added.size, 0);
  });

  test('failure path: state is unchanged when applyListResult is not called', () => {
    // load() only sets loading=false and error on failure; items/marks are untouched.
    const s = createTabState();
    applyListResult(s, { tickets: [{ ticket_id: 't1' }] }, tickets, { now: T1 });
    applyListResult(s, { tickets: [{ ticket_id: 't1' }, { ticket_id: 't2' }] }, tickets, { now: T2 });
    const snapshot = { items: s.items, marks: s.marks, lastUpdated: s.lastUpdated, filter: s.filter };
    s.loading = false;
    s.error = { kind: 'server', status: 500, path: 'tickets' };
    assert.equal(s.items, snapshot.items);
    assert.equal(s.marks, snapshot.marks);
    assert.deepEqual(ids(s.marks.added), ['t2']);
    assert.equal(s.lastUpdated, T2);
  });
});
