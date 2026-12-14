// Time-off balance panel shown above the Time off table (Requirement 12).
// Summary cards for top-level scalar values, one grouped card per nested object. Errors are shown
// inside this panel only (role="alert"), never in the top banner (Requirement 12.3).
// Rendering only; main-view.js owns loading. Text goes in through el() (textContent).

import { el, clear } from '../dom.js';
import { humanizeKey, formatValue } from '../format.js';
import { errorText } from './banner.js';

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Unwrap `{ "balance": { ... } }` style responses. Only keys that mention "balance" are unwrapped,
 * so a response with a single leave type (for example `{ "vacation": {...} }`) keeps its group.
 * Pure; exported for tests.
 */
export function unwrapBalance(data) {
  if (!isPlainObject(data)) return data;
  const keys = Object.keys(data);
  if (keys.length === 1 && /balance/i.test(keys[0]) && isPlainObject(data[keys[0]])) return data[keys[0]];
  return data;
}

/**
 * Split balance data into summary values and nested groups. Pure; exported for tests.
 * Scalars and arrays become summary entries (arrays via formatValue); plain objects become groups
 * with one level of label/value pairs (deeper values via formatValue).
 * @returns {{summary: {label: string, value: string}[], groups: {label: string, entries: {label: string, value: string}[]}[]}}
 */
export function balanceModel(data) {
  const obj = unwrapBalance(data);
  if (!isPlainObject(obj)) {
    return { summary: [{ label: 'Balance', value: formatValue(obj) }], groups: [] };
  }
  const summary = [];
  const groups = [];
  for (const [key, value] of Object.entries(obj)) {
    if (isPlainObject(value)) {
      groups.push({
        label: humanizeKey(key),
        entries: Object.entries(value).map(([k, v]) => ({ label: humanizeKey(k), value: formatValue(v) })),
      });
    } else {
      summary.push({ label: humanizeKey(key), value: formatValue(value) });
    }
  }
  return { summary, groups };
}

function summaryCard({ label, value }) {
  return el(
    'div',
    { class: 'card balance-card' },
    el('div', { class: 'balance-card-label muted' }, label),
    el('div', { class: 'balance-card-value' }, value),
  );
}

function groupCard({ label, entries }) {
  return el(
    'div',
    { class: 'card balance-group' },
    el('h4', { class: 'balance-group-title' }, label),
    entries.length === 0
      ? el('p', { class: 'muted' }, '-')
      : el('dl', { class: 'kv balance-kv' }, entries.map((e) => [el('dt', null, e.label), el('dd', null, e.value)])),
  );
}

/**
 * Render the balance panel into `container` (previous content is removed).
 * @param {HTMLElement} container
 * @param {{loading?: boolean, data?: unknown, error?: object} | undefined} balance
 */
export function renderBalance(container, balance) {
  clear(container);
  if (!balance) return;
  const { loading, data, error } = balance;
  const hasData = data !== undefined;

  const body = [];
  if (loading) {
    body.push(
      el(
        'p',
        { class: 'loading', role: 'status' },
        el('span', { class: 'spinner', 'aria-hidden': 'true' }),
        ' Loading balance…',
      ),
    );
  }
  if (error && !loading) {
    body.push(el('p', { class: 'balance-error error-text', role: 'alert' }, `Could not load the balance. ${errorText(error)}`));
  }
  if (hasData) {
    const { summary, groups } = balanceModel(data);
    if (summary.length === 0 && groups.length === 0) {
      body.push(el('p', { class: 'muted' }, 'No balance data.'));
    }
    if (summary.length > 0) body.push(el('div', { class: 'balance-cards' }, summary.map(summaryCard)));
    if (groups.length > 0) body.push(el('div', { class: 'balance-groups' }, groups.map(groupCard)));
  }
  if (body.length === 0) return;

  container.appendChild(
    el(
      'section',
      { class: 'balance-panel', 'aria-labelledby': 'balance-title', 'aria-busy': loading ? 'true' : 'false' },
      el('h3', { id: 'balance-title' }, 'Time-off balance'),
      body,
    ),
  );
}
