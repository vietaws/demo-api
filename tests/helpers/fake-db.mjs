// Fake_DB: in-memory implementation of the design's `db` interface, so the CRUD core
// runs under `node --test` with no network and no AWS SDK (Requirement 25.2).
//
//   get(id)                   -> item | null
//   put(item)                 -> void                 unconditional write
//   create(item)              -> void                 conditional: fails if the ID exists
//   update(id, item)          -> void                 conditional: HttpError(404) if absent
//   delete(id)                -> void                 conditional: HttpError(404) if absent
//   scan({ limit, startKey }) -> { items, lastKey }   one page; lastKey null when done
//   count()                   -> number
//
// Every method is async, like the DocumentClient adapter. Items are deep-copied on the
// way in and out, so a caller mutating a returned object cannot change the table.
import { HttpError } from '../../infra/lambda/lib/http.mjs';

const clone = (value) => structuredClone(value);

/**
 * @param {object}  options
 * @param {string}  options.idField   partition key name, e.g. 'employee_id'
 * @param {object[]} [options.items]  initial table contents
 * @param {boolean|string|Error} [options.fail]  when set, every call rejects with this
 *        error (true -> a generic Error), for unexpected-error (500) tests
 */
export function createFakeDb({ idField, items = [], fail } = {}) {
  if (typeof idField !== 'string' || idField === '') {
    throw new TypeError('createFakeDb requires an idField');
  }
  const table = new Map();
  for (const item of items) table.set(keyOf(item), clone(item));

  function keyOf(item) {
    const id = item?.[idField];
    if (typeof id !== 'string' || id === '') {
      throw new TypeError(`Fake_DB item is missing string key ${idField}`);
    }
    return id;
  }

  function checkFail() {
    if (!fail) return;
    if (fail instanceof Error) throw fail;
    throw new Error(typeof fail === 'string' ? fail : 'Fake_DB failure');
  }

  const notFound = () => new HttpError(404, 'Item not found');

  // Stable scan order (sorted by key) so pages are deterministic across runs.
  const sortedKeys = () => [...table.keys()].sort();

  return {
    idField,

    async get(id) {
      checkFail();
      return table.has(id) ? clone(table.get(id)) : null;
    },

    async put(item) {
      checkFail();
      table.set(keyOf(item), clone(item));
    },

    async create(item) {
      checkFail();
      const id = keyOf(item);
      if (table.has(id)) {
        // Same shape as the SDK's conditional failure; the adapter retries with a fresh ID.
        const err = new Error(`Item ${id} already exists`);
        err.name = 'ConditionalCheckFailedException';
        throw err;
      }
      table.set(id, clone(item));
    },

    async update(id, item) {
      checkFail();
      if (!table.has(id)) throw notFound();
      table.set(id, clone({ ...item, [idField]: id }));
    },

    async delete(id) {
      checkFail();
      if (!table.has(id)) throw notFound();
      table.delete(id);
    },

    async scan({ limit, startKey } = {}) {
      checkFail();
      let keys = sortedKeys();
      if (startKey && startKey[idField] !== undefined) {
        const after = String(startKey[idField]);
        keys = keys.filter((k) => k > after);
      }
      const size = Number.isInteger(limit) && limit > 0 ? limit : keys.length;
      const page = keys.slice(0, size);
      const more = keys.length > page.length;
      return {
        items: page.map((k) => clone(table.get(k))),
        lastKey: more && page.length > 0 ? { [idField]: page[page.length - 1] } : null,
      };
    },

    async count() {
      checkFail();
      return table.size;
    },

    // Test-only inspection, not part of the db interface. Never throws.
    snapshot() {
      return sortedKeys().map((k) => clone(table.get(k)));
    },
  };
}
