// Infers list, ID, and column shapes from API responses at runtime.
// The API schema declares a response shape only for GET /employees, so nothing here assumes one.
// Pure module: no DOM access and no imports.

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasValue(value) {
  return value !== undefined && value !== null;
}

/** A plain object, or a non-empty array whose elements are all plain objects. */
function isObjectLike(value) {
  if (isPlainObject(value)) return true;
  return Array.isArray(value) && value.length > 0 && value.every(isPlainObject);
}

function objectItems(items) {
  return Array.isArray(items) ? items.filter(isPlainObject) : [];
}

/**
 * 'start_date' -> 'Start date', 'employeeId' -> 'Employee id', 'employeeID' -> 'Employee id'.
 * Matches design.md humanizeKey. format.js re-exports this function, so there is one implementation.
 */
export function humanizeKey(key) {
  const words = String(key ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/[_\-\s]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : '';
}

/**
 * Finds the item array in a list response.
 * Order: response[listKey] array -> response itself if array -> first top-level array property -> null.
 * @returns {{items: object[] | null, nextToken?: string, totalCount?: number}}
 */
export function extractList(response, listKey) {
  const result = { items: null };

  if (Array.isArray(response)) {
    result.items = response;
    return result;
  }
  if (!isPlainObject(response)) return result;

  if (listKey && Array.isArray(response[listKey])) {
    result.items = response[listKey];
  } else {
    const firstArray = Object.values(response).find(Array.isArray);
    if (firstArray) result.items = firstArray;
  }

  const token = typeof response.next_token === 'string' && response.next_token !== ''
    ? response.next_token
    : typeof response.nextToken === 'string' && response.nextToken !== ''
      ? response.nextToken
      : undefined;
  if (token !== undefined) result.nextToken = token;

  if (typeof response.total_count === 'number' && Number.isFinite(response.total_count)) {
    result.totalCount = response.total_count;
  }
  return result;
}

/**
 * Picks the ID field name. Candidates in priority order: idParam, 'id', the first key ending in '_id'.
 * Each candidate is checked in the first item, then in any other item.
 * @returns {string | null}
 */
export function detectIdField(items, idParam) {
  const list = objectItems(items);
  if (list.length === 0) return null;

  const hasKey = (item, key) => hasValue(item[key]) && !isObjectLike(item[key]);

  for (const candidate of [idParam, 'id']) {
    if (candidate && list.some((item) => hasKey(item, candidate))) return candidate;
  }
  for (const item of list) {
    const key = Object.keys(item).find((k) => k.endsWith('_id') && hasKey(item, k));
    if (key) return key;
  }
  return null;
}

/**
 * Table columns: [idField, ...preferred present in the data, ...other keys in first-seen order].
 * Keys whose non-null values are objects (or arrays of objects) in every item are left out.
 * No duplicates; at most `max` columns.
 * @returns {string[]}
 */
export function deriveColumns(items, idField, preferred = [], max = 7) {
  const list = objectItems(items);

  const seen = [];
  const seenSet = new Set();
  for (const item of list) {
    for (const key of Object.keys(item)) {
      if (!seenSet.has(key)) {
        seenSet.add(key);
        seen.push(key);
      }
    }
  }

  const objectOnly = (key) => {
    const values = list.map((item) => item[key]).filter(hasValue);
    return values.length > 0 && values.every(isObjectLike);
  };

  const columns = [];
  const add = (key) => {
    if (columns.length < max && key && !columns.includes(key)) columns.push(key);
  };

  if (idField) add(idField);
  for (const key of preferred || []) {
    if (seenSet.has(key) && !objectOnly(key)) add(key);
  }
  for (const key of seen) {
    if (!objectOnly(key)) add(key);
  }
  return columns.slice(0, Math.max(0, max));
}

/** {"employee": {...}} -> {...}. Anything else is returned unchanged. */
export function unwrapDetail(response) {
  if (!isPlainObject(response)) return response;
  const keys = Object.keys(response);
  if (keys.length === 1 && isPlainObject(response[keys[0]])) return response[keys[0]];
  return response;
}

/**
 * Top-level fields for the detail popup.
 * kind: 'objectArray' (non-empty array of plain objects), 'scalarArray' (any other array, including empty),
 * 'object' (plain object), 'scalar' (everything else, including null).
 * @returns {{key: string, label: string, kind: 'scalar'|'objectArray'|'object'|'scalarArray', value: unknown}[]}
 */
export function flattenForDisplay(obj) {
  if (!isPlainObject(obj)) return [];
  return Object.keys(obj).map((key) => {
    const value = obj[key];
    let kind = 'scalar';
    if (Array.isArray(value)) kind = isObjectLike(value) ? 'objectArray' : 'scalarArray';
    else if (isPlainObject(value)) kind = 'object';
    return { key, label: humanizeKey(key), kind, value };
  });
}
