import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { diffItems, stableStringify } from '../js/diff.js';

const ids = (set) => [...set].sort();

describe('stableStringify', () => {
  test('sorts object keys', () => {
    assert.equal(stableStringify({ b: 1, a: 2 }), '{"a":2,"b":1}');
  });

  test('sorts nested object keys recursively, including objects in arrays', () => {
    const a = { z: { y: 1, x: [{ q: 1, p: 2 }] }, a: 0 };
    const b = { a: 0, z: { x: [{ p: 2, q: 1 }], y: 1 } };
    assert.equal(stableStringify(a), stableStringify(b));
    assert.equal(stableStringify(a), '{"a":0,"z":{"x":[{"p":2,"q":1}],"y":1}}');
  });

  test('keeps array order', () => {
    assert.notEqual(stableStringify([1, 2]), stableStringify([2, 1]));
    assert.equal(stableStringify([3, 1, 2]), '[3,1,2]');
  });

  test('omits undefined object values', () => {
    assert.equal(stableStringify({ a: 1, b: undefined }), '{"a":1}');
    assert.equal(stableStringify({ a: 1, b: undefined }), stableStringify({ a: 1 }));
  });

  test('handles primitives and null', () => {
    assert.equal(stableStringify(null), 'null');
    assert.equal(stableStringify(42), '42');
    assert.equal(stableStringify('x'), '"x"');
    assert.equal(stableStringify(true), 'true');
    assert.equal(stableStringify(undefined), undefined);
  });
});

describe('diffItems', () => {
  test('detects added, updated, unchanged; removed items are not marked', () => {
    const oldItems = [
      { id: 1, name: 'A' },
      { id: 2, name: 'B' },
      { id: 3, name: 'C' }, // removed
    ];
    const newItems = [
      { id: 1, name: 'A' }, // unchanged
      { id: 2, name: 'B2' }, // updated
      { id: 4, name: 'D' }, // added
    ];
    const { added, updated } = diffItems(oldItems, newItems, 'id');
    assert.deepEqual(ids(added), ['4']);
    assert.deepEqual(ids(updated), ['2']);
    assert.ok(!added.has('3') && !updated.has('3'));
    assert.ok(!added.has('1') && !updated.has('1'));
  });

  test('result values are Sets of strings', () => {
    const { added, updated } = diffItems([{ id: 1, v: 1 }], [{ id: 1, v: 2 }, { id: 2 }], 'id');
    assert.ok(added instanceof Set);
    assert.ok(updated instanceof Set);
    for (const v of [...added, ...updated]) assert.equal(typeof v, 'string');
    assert.ok(added.has('2'));
    assert.ok(updated.has('1'));
  });

  test('key order does not count as a change, including nested objects', () => {
    const oldItems = [{ id: 'e1', name: 'X', addr: { city: 'SG', zip: '1' } }];
    const newItems = [{ addr: { zip: '1', city: 'SG' }, name: 'X', id: 'e1' }];
    const { added, updated } = diffItems(oldItems, newItems, 'id');
    assert.equal(added.size, 0);
    assert.equal(updated.size, 0);
  });

  test('array order does count as a change', () => {
    const { updated } = diffItems(
      [{ id: 1, tags: ['a', 'b'] }],
      [{ id: 1, tags: ['b', 'a'] }],
      'id',
    );
    assert.deepEqual(ids(updated), ['1']);
  });

  test('items without ID (missing, null, empty string) are ignored in both lists', () => {
    const oldItems = [{ name: 'no id' }, { id: null, name: 'n' }, { id: '', name: 'e' }, { id: 1, name: 'A' }];
    const newItems = [
      { name: 'no id changed' },
      { id: null, name: 'n2' },
      { id: '', name: 'e2' },
      { id: 1, name: 'A' },
      null,
      'not-an-object',
    ];
    const { added, updated } = diffItems(oldItems, newItems, 'id');
    assert.equal(added.size, 0);
    assert.equal(updated.size, 0);
    assert.ok(!added.has('') && !added.has('null') && !added.has('undefined'));
  });

  test('numeric and string IDs match each other', () => {
    const r1 = diffItems([{ id: 7, n: 'a' }], [{ id: '7', n: 'a' }], 'id');
    assert.equal(r1.added.size, 0);
    // The serialized content differs (number vs string id), so it counts as updated, not added.
    assert.deepEqual(ids(r1.updated), ['7']);

    const r2 = diffItems([{ id: '7', n: 'a' }], [{ id: 7, n: 'b' }], 'id');
    assert.equal(r2.added.size, 0);
    assert.deepEqual(ids(r2.updated), ['7']);
  });

  test('null/undefined inputs or idField return empty sets', () => {
    const list = [{ id: 1 }];
    for (const [o, n, f] of [
      [null, list, 'id'],
      [list, null, 'id'],
      [undefined, undefined, 'id'],
      [list, [{ id: 2 }], null],
      [list, [{ id: 2 }], undefined],
      [list, [{ id: 2 }], ''],
    ]) {
      const { added, updated } = diffItems(o, n, f);
      assert.ok(added instanceof Set && updated instanceof Set);
      assert.equal(added.size, 0);
      assert.equal(updated.size, 0);
    }
  });

  test('uses the given idField', () => {
    const { added } = diffItems(
      [{ employeeId: 'a', id: 1 }],
      [{ employeeId: 'a', id: 1 }, { employeeId: 'b', id: 1 }],
      'employeeId',
    );
    assert.deepEqual(ids(added), ['b']);
  });

  test('consecutive refreshes: second diff replaces the first (Req 10.5)', () => {
    const A = [{ id: 1, v: 'a' }, { id: 2, v: 'a' }];
    const B = [{ id: 1, v: 'b' }, { id: 2, v: 'a' }, { id: 3, v: 'a' }];
    const C = [{ id: 1, v: 'b' }, { id: 2, v: 'c' }, { id: 3, v: 'a' }, { id: 4, v: 'a' }];

    let marks = diffItems(A, B, 'id');
    assert.deepEqual(ids(marks.added), ['3']);
    assert.deepEqual(ids(marks.updated), ['1']);

    marks = diffItems(B, C, 'id');
    // Only changes relative to B: 1 and 3 are no longer marked.
    assert.deepEqual(ids(marks.added), ['4']);
    assert.deepEqual(ids(marks.updated), ['2']);
    assert.ok(!marks.added.has('3'));
    assert.ok(!marks.updated.has('1'));

    // Contrast: diffing against A would mark more, proving the B baseline is used.
    const vsA = diffItems(A, C, 'id');
    assert.deepEqual(ids(vsA.added), ['3', '4']);
    assert.deepEqual(ids(vsA.updated), ['1', '2']);
  });
});
