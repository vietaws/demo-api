// Detail popup (Requirement 11). One <dialog> at a time, appended to document.body, opened with
// showModal() for native focus containment and Escape handling. Removed from the DOM on close.
// All API data goes in through el() text nodes; no HTML strings.

import { el, clear } from '../dom.js';
import { pathFor } from '../api.js';
import { unwrapDetail, flattenForDisplay, humanizeKey } from '../normalize.js';
import { formatValue, badgeTone } from '../format.js';
import { errorText } from './banner.js';

/** Nested objects deeper than this are shown as JSON text. */
export const MAX_DEPTH = 3;

let current = null; // { dialog, body, opener, closed }
let titleSeq = 0;

function isEmptyValue(value) {
  return value === null || value === undefined || value === '';
}

function logFailure(err) {
  // kind, status, and path only (Requirement 14.4).
  console.error('API request failed', { kind: err && err.kind, status: err && err.status, path: err && err.path });
}

function loadingIndicator(text) {
  return el('p', { class: 'loading', role: 'status' }, el('span', { class: 'spinner', 'aria-hidden': 'true' }), ` ${text}`);
}

function scalarContent(key, value) {
  const text = formatValue(value, { forTable: true });
  const tone = isEmptyValue(value) ? null : badgeTone(key, value);
  return tone ? el('span', { class: `badge badge-${tone}` }, text) : text;
}

/** Union of keys across object items, in first-seen order. Pure; exported for tests. */
export function unionKeys(items) {
  const keys = [];
  const seen = new Set();
  for (const item of items || []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    for (const key of Object.keys(item)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys;
}

function nestedTable(label, items) {
  const columns = unionKeys(items);
  return el(
    'div',
    { class: 'table-wrap nested-table', tabindex: '0', role: 'region', 'aria-label': label },
    el(
      'table',
      null,
      el('caption', { class: 'visually-hidden' }, label),
      el('thead', null, el('tr', null, columns.map((c) => el('th', { scope: 'col' }, humanizeKey(c))))),
      el(
        'tbody',
        null,
        items.map((item) =>
          el('tr', null, columns.map((c) => el('td', null, scalarContent(c, item ? item[c] : undefined)))),
        ),
      ),
    ),
  );
}

function valueContent(field, depth) {
  switch (field.kind) {
    case 'objectArray':
      return nestedTable(field.label, field.value);
    case 'scalarArray':
      return formatValue(field.value, { forTable: true });
    case 'object':
      if (depth < MAX_DEPTH) {
        const rows = flattenForDisplay(field.value);
        return rows.length ? renderFields(rows, depth + 1) : '-';
      }
      return formatValue(field.value, { forTable: false });
    default:
      return scalarContent(field.key, field.value);
  }
}

function renderFields(fields, depth = 1) {
  const items = [];
  for (const field of fields) {
    items.push(el('dt', null, field.label));
    items.push(el('dd', null, valueContent(field, depth)));
  }
  return el('dl', { class: depth > 1 ? 'kv kv-nested' : 'kv' }, items);
}

function rawJson(response) {
  let json;
  try {
    json = JSON.stringify(response, null, 2);
  } catch {
    json = String(response);
  }
  return el('details', { class: 'raw-response' }, el('summary', null, 'Raw JSON'), el('pre', null, json ?? 'null'));
}

function renderDetail(body, response) {
  clear(body);
  const obj = unwrapDetail(response);
  const fields = flattenForDisplay(obj);
  if (fields.length) body.appendChild(renderFields(fields));
  else body.appendChild(el('p', { class: 'muted' }, 'The response has no fields to show.'));
  body.appendChild(rawJson(response));
}

function renderError(body, err) {
  clear(body);
  body.appendChild(el('p', { class: 'error-text', role: 'alert' }, errorText(err)));
}

/** Close the open detail popup, if any. Safe to call when none is open. */
export function closeDetail() {
  if (current && current.dialog.open) current.dialog.close();
  else if (current) current.dialog.remove();
}

/**
 * Open the detail popup for one object and load it (Requirement 11).
 * @param {{
 *   entity: {singular: string, detailPath: string, idParam: string},
 *   id: string,
 *   opener?: HTMLElement,
 *   apiGet: (path: string, query?: object) => Promise<any>,
 * }} options
 * @returns {Promise<void>} resolves when the load finishes (or is ignored)
 */
export async function openDetail({ entity, id, opener, apiGet }) {
  closeDetail();

  const titleId = `detail-title-${++titleSeq}`;
  const body = el('div', { class: 'dialog-body', 'aria-busy': 'true' }, loadingIndicator('Loading…'));
  const closeButton = el('button', { type: 'button', class: 'btn', 'aria-label': 'Close' }, 'Close');
  const dialog = el(
    'dialog',
    { class: 'detail-dialog', 'aria-labelledby': titleId },
    el('div', { class: 'dialog-header' }, el('h2', { id: titleId }, `${entity.singular} ${id}`), closeButton),
    body,
  );
  const state = { dialog, body, opener, closed: false };
  current = state;

  closeButton.addEventListener('click', () => dialog.close());
  // Backdrop clicks target the dialog element itself; content clicks target its children.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => {
    state.closed = true;
    dialog.remove();
    if (current === state) current = null;
    if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
  });

  document.body.appendChild(dialog);
  dialog.showModal();
  closeButton.focus();

  const stale = () => state.closed || current !== state;

  let response;
  try {
    response = await apiGet(pathFor(entity.detailPath, { [entity.idParam]: id }));
  } catch (err) {
    if (stale()) return;
    // 'unauthorized' already went through onSessionExpired (Requirement 6.7).
    if (err && err.kind === 'unauthorized') {
      closeDetail();
      return;
    }
    logFailure(err);
    body.setAttribute('aria-busy', 'false');
    renderError(body, err);
    return;
  }
  if (stale()) return;
  body.setAttribute('aria-busy', 'false');
  renderDetail(body, response);
}
