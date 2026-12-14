// Pure value-formatting helpers. No DOM access.

// Single source for field labels so table headers and the detail popup never drift.
export { humanizeKey } from './normalize.js';

const DATE_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

const BADGE_FIELDS = new Set(['status', 'priority', 'type']);
const GREEN = new Set(['approved', 'completed', 'closed', 'resolved', 'active', 'sent']);
const ORANGE = new Set(['pending', 'open', 'in_progress', 'submitted', 'medium']);
const RED = new Set(['rejected', 'cancelled', 'canceled', 'denied', 'high', 'urgent', 'critical']);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function formatDateOnly(str, match) {
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  const ms = Date.UTC(y, m - 1, d);
  const check = new Date(ms);
  if (
    Number.isNaN(ms) ||
    check.getUTCFullYear() !== y ||
    check.getUTCMonth() !== m - 1 ||
    check.getUTCDate() !== d
  ) {
    return str;
  }
  return new Intl.DateTimeFormat(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(check);
}

function formatString(str) {
  if (str === '') return '-';
  const dateOnly = DATE_ONLY_RE.exec(str);
  if (dateOnly) return formatDateOnly(str, dateOnly);
  if (DATE_TIME_RE.test(str)) {
    const date = new Date(str);
    return Number.isNaN(date.getTime()) ? str : date.toLocaleString();
  }
  return str;
}

function formatScalar(value) {
  if (value === null || value === undefined) return '-';
  if (typeof value === 'string') return formatString(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return String(value);
}

/**
 * Formats a value for display as a string.
 * @param {unknown} value
 * @param {{forTable?: boolean}} [options]
 * @returns {string}
 */
export function formatValue(value, { forTable = true } = {}) {
  if (Array.isArray(value)) {
    if (value.length === 0) return '-';
    const hasObjects = value.some((v) => v !== null && typeof v === 'object');
    if (hasObjects) {
      if (!forTable) return JSON.stringify(value);
      return value.length === 1 ? '1 item' : `${value.length} items`;
    }
    return value.map((v) => formatScalar(v)).join(', ');
  }
  if (isPlainObject(value)) {
    if (!forTable) return JSON.stringify(value);
    const n = Object.keys(value).length;
    return n === 1 ? '{1 field}' : `{${n} fields}`;
  }
  return formatScalar(value);
}

/**
 * Badge colour for status/priority/type fields, or null for other fields.
 * @param {string} field
 * @param {unknown} value
 * @returns {'green'|'orange'|'red'|'gray'|null}
 */
export function badgeTone(field, value) {
  if (!BADGE_FIELDS.has(String(field ?? '').toLowerCase())) return null;
  const v = String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (GREEN.has(v)) return 'green';
  if (ORANGE.has(v)) return 'orange';
  if (RED.has(v)) return 'red';
  return 'gray';
}
