// Pure list helpers for filtering and paging table rows. No DOM access.

import { formatValue } from './format.js';

/**
 * Case-insensitive substring filter over the formatted values of the given columns.
 * Empty or whitespace-only text returns a copy of all items.
 * @param {object[]} items
 * @param {string[]} columns
 * @param {string} text
 * @returns {object[]}
 */
export function filterRows(items, columns, text) {
  const list = Array.isArray(items) ? items : [];
  const needle = String(text ?? '').trim().toLowerCase();
  if (needle === '') return list.slice();
  const cols = Array.isArray(columns) ? columns : [];
  return list.filter((item) => {
    if (item === null || typeof item !== 'object') return false;
    return cols.some((col) => formatValue(item[col]).toLowerCase().includes(needle));
  });
}

/**
 * Returns one page of items. Page is clamped to 1..pageCount; non-numeric pages become 1.
 * @param {object[]} items
 * @param {number} page
 * @param {number} [pageSize=20]
 * @returns {{pageItems: object[], page: number, pageCount: number}}
 */
export function paginate(items, page, pageSize = 20) {
  const list = Array.isArray(items) ? items : [];
  const size = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 20;
  const pageCount = Math.max(1, Math.ceil(list.length / size));
  let p = Number(page);
  p = Number.isFinite(p) ? Math.floor(p) : 1;
  p = Math.min(Math.max(p, 1), pageCount);
  const start = (p - 1) * size;
  return { pageItems: list.slice(start, start + size), page: p, pageCount };
}
