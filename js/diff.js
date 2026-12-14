// Change detection between two loads of the same list. Pure, no imports.

/**
 * JSON.stringify with object keys sorted recursively, so two objects with the
 * same content always produce the same string. Arrays keep their order.
 * Follows JSON.stringify rules otherwise (undefined/function values in objects
 * are omitted, toJSON is honored).
 * @param {unknown} value
 * @returns {string|undefined}
 */
export function stableStringify(value) {
  return JSON.stringify(value, (_key, val) => {
    if (val === null || typeof val !== 'object' || Array.isArray(val)) return val;
    const sorted = {};
    for (const k of Object.keys(val).sort()) sorted[k] = val[k];
    return sorted;
  });
}

function idOf(item, idField) {
  if (item === null || typeof item !== 'object') return null;
  const raw = item[idField];
  if (raw === undefined || raw === null) return null;
  const id = String(raw);
  return id === '' ? null : id;
}

/**
 * Compares two item lists by ID.
 * @param {object[]|null|undefined} oldItems
 * @param {object[]|null|undefined} newItems
 * @param {string|null|undefined} idField
 * @returns {{added: Set<string>, updated: Set<string>}}
 */
export function diffItems(oldItems, newItems, idField) {
  const added = new Set();
  const updated = new Set();
  if (!Array.isArray(oldItems) || !Array.isArray(newItems) || !idField) {
    return { added, updated };
  }

  const before = new Map();
  for (const item of oldItems) {
    const id = idOf(item, idField);
    if (id !== null) before.set(id, stableStringify(item));
  }

  for (const item of newItems) {
    const id = idOf(item, idField);
    if (id === null) continue;
    if (!before.has(id)) added.add(id);
    else if (before.get(id) !== stableStringify(item)) updated.add(id);
  }

  return { added, updated };
}
