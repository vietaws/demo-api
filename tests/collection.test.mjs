import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { filterRows, paginate } from '../js/collection.js';

const rows = [
  { id: 1, name: 'Alice', dept: 'Engineering', remote: true, note: null, secret: 'zebra' },
  { id: 2, name: 'Bob', dept: 'Sales', remote: false, note: 'Lead', secret: 'zebra' },
  { id: 3, name: 'Carol', dept: 'engineering ops', remote: false, note: '', secret: 'lion' },
];
const cols = ['name', 'dept', 'remote', 'note'];

const ids = (list) => list.map((r) => r.id);

describe('filterRows', () => {
  test('matches on the first listed column', () => {
    assert.deepEqual(ids(filterRows(rows, cols, 'bob')), [2]);
  });

  test('matches on a non-first listed column', () => {
    assert.deepEqual(ids(filterRows(rows, cols, 'Sales')), [2]);
  });

  test('is case-insensitive', () => {
    assert.deepEqual(ids(filterRows(rows, cols, 'ENGINEERING')), [1, 3]);
    assert.deepEqual(ids(filterRows(rows, cols, 'aLiCe')), [1]);
  });

  test('trims the search text', () => {
    assert.deepEqual(ids(filterRows(rows, cols, '  carol  ')), [3]);
  });

  test('empty, whitespace-only, null and undefined text return all items as a copy', () => {
    for (const text of ['', '   ', '\t\n', null, undefined]) {
      const out = filterRows(rows, cols, text);
      assert.deepEqual(out, rows);
      assert.notEqual(out, rows);
    }
  });

  test('returns [] when nothing matches', () => {
    assert.deepEqual(filterRows(rows, cols, 'nonexistent'), []);
  });

  test('does not search columns that are not listed', () => {
    assert.deepEqual(filterRows(rows, cols, 'zebra'), []);
    assert.deepEqual(ids(filterRows(rows, ['secret'], 'zebra')), [1, 2]);
  });

  test('matches against formatted values (booleans as Yes/No)', () => {
    assert.deepEqual(ids(filterRows(rows, ['remote'], 'yes')), [1]);
    assert.deepEqual(ids(filterRows(rows, ['remote'], 'no')), [2, 3]);
    assert.deepEqual(filterRows(rows, ['remote'], 'true'), []);
  });

  test('null and empty-string cells format as "-" and match "-"', () => {
    assert.deepEqual(ids(filterRows(rows, ['note'], '-')), [1, 3]);
    assert.deepEqual(filterRows(rows, ['note'], 'null'), []);
  });

  test('null/non-object items are skipped safely when filtering', () => {
    const mixed = [null, undefined, 'str', 42, { id: 9, name: 'Zed' }];
    assert.deepEqual(ids(filterRows(mixed, ['name'], 'zed')), [9]);
  });

  test('non-array items and columns are handled safely', () => {
    assert.deepEqual(filterRows(null, cols, 'a'), []);
    assert.deepEqual(filterRows(undefined, cols, ''), []);
    assert.deepEqual(filterRows(rows, null, 'alice'), []);
  });
});

const make = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1 }));

describe('paginate', () => {
  test('0 items: pageCount 1 and empty pageItems', () => {
    assert.deepEqual(paginate([], 1), { pageItems: [], page: 1, pageCount: 1 });
  });

  test('20 items: exactly one page', () => {
    const r = paginate(make(20), 1);
    assert.equal(r.pageCount, 1);
    assert.equal(r.pageItems.length, 20);
    assert.equal(r.page, 1);
  });

  test('21 items: two pages, second page has 1 item', () => {
    const items = make(21);
    const p1 = paginate(items, 1);
    assert.equal(p1.pageCount, 2);
    assert.equal(p1.pageItems.length, 20);
    const p2 = paginate(items, 2);
    assert.equal(p2.page, 2);
    assert.deepEqual(p2.pageItems, [{ id: 21 }]);
  });

  test('clamps out-of-range and non-numeric pages', () => {
    const items = make(45); // 3 pages
    assert.equal(paginate(items, 0).page, 1);
    assert.equal(paginate(items, -1).page, 1);
    assert.equal(paginate(items, 99).page, 3);
    assert.deepEqual(ids(paginate(items, 99).pageItems), [41, 42, 43, 44, 45]);
    assert.equal(paginate(items, 'x').page, 1);
    assert.equal(paginate(items, undefined).page, 1);
    assert.equal(paginate(items, NaN).page, 1);
    assert.equal(paginate(items, '2').page, 2);
  });

  test('custom pageSize', () => {
    const items = make(10);
    const r = paginate(items, 2, 3);
    assert.equal(r.pageCount, 4);
    assert.deepEqual(ids(r.pageItems), [4, 5, 6]);
    assert.deepEqual(ids(paginate(items, 4, 3).pageItems), [10]);
  });

  test('invalid pageSize falls back to 20', () => {
    const items = make(21);
    for (const size of [0, -5, NaN, Infinity]) {
      assert.equal(paginate(items, 1, size).pageCount, 2);
    }
  });

  test('non-array items are treated as empty', () => {
    assert.deepEqual(paginate(null, 3), { pageItems: [], page: 1, pageCount: 1 });
  });
});
