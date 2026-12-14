// Entity_Function for 'time-off' (Lambda Handler: time-off.handler).
// CRUD over the time-off table plus the balance route GET /time-off/balance (Requirement 13).
// Importing this module touches neither the AWS SDK nor process.env (Requirement 25.3):
// the DynamoDB-backed handler is built on the first invocation only.
//
// Balance response (design.md "Balance response (time-off)"), a flat object:
//   { "<type>": { allowance, used, remaining }, ..., employee_id?: string }
// There is no { balance: {...} } wrapper. js/ui/balance.js renders each nested object as a
// group card and the echoed employee_id as a summary card.
//
// Edge-case rules (not fixed by the design; chosen here):
// - Every YEARLY_ALLOWANCE type is always present, with used 0 when nothing is approved.
// - An approved item whose type has no allowance is still counted, under its own type with
//   allowance 0 (so remaining is negative). Items with a missing or non-string type are skipped.
// - Dates are 'YYYY-MM-DD' (a longer ISO timestamp uses its date part). A missing or
//   invalid date, or end_date before start_date, contributes 0 days.
// - The employee_id filter applies only when the query value is a non-empty string.
//   The echoed employee_id is written last, so it wins over a type literally named 'employee_id'.
import { createCrudHandler } from './lib/crud.mjs';
import { dynamoDb } from './lib/dynamo.mjs';
import { json, error, logError } from './lib/http.mjs';
import { byKey } from './entities.mjs';

const ENTITY_KEY = 'time-off';
const entityConfig = byKey(ENTITY_KEY);

const DAY_MS = 24 * 60 * 60 * 1000;

/** Days per year per time-off type (Requirement 13.1). Seed data may only use these types. */
export const YEARLY_ALLOWANCE = Object.freeze({
  annual: 15,
  sick: 10,
  personal: 5,
});

/** Parse a 'YYYY-MM-DD' calendar date (or the date part of an ISO timestamp) to UTC ms, else null. */
function parseDate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const back = new Date(ms);
  // Reject rollovers such as 2025-02-30.
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms;
}

/**
 * Inclusive calendar days from start to end (same day = 1).
 * Returns 0 for an invalid date or when end is before start. Pure.
 */
export function inclusiveDays(start, end) {
  const s = parseDate(start);
  const e = parseDate(end);
  if (s === null || e === null || e < s) return 0;
  return Math.round((e - s) / DAY_MS) + 1;
}

/**
 * Balance over a list of time-off items (Requirements 13.2-13.5). Pure.
 * @param {object[]} items
 * @param {{ employeeId?: string, allowance?: Record<string, number> }} [options]
 * @returns {Record<string, {allowance: number, used: number, remaining: number} | string>}
 */
export function computeBalance(items, { employeeId, allowance = YEARLY_ALLOWANCE } = {}) {
  const filtered = typeof employeeId === 'string' && employeeId !== '';
  // Null prototype: a type such as '__proto__' becomes an ordinary own key.
  const used = Object.create(null);
  for (const type of Object.keys(allowance)) used[type] = 0;

  for (const item of items || []) {
    if (!item || item.status !== 'approved') continue;
    if (filtered && item.employee_id !== employeeId) continue;
    if (typeof item.type !== 'string' || item.type === '') continue;
    used[item.type] = (used[item.type] ?? 0) + inclusiveDays(item.start_date, item.end_date);
  }

  const out = Object.create(null);
  for (const type of Object.keys(used)) {
    const total = Object.hasOwn(allowance, type) ? allowance[type] : 0;
    out[type] = { allowance: total, used: used[type], remaining: total - used[type] };
  }
  if (filtered) out.employee_id = employeeId;
  return out;
}

/** Read every item, following scan pages until lastKey is null. */
async function scanAll(db) {
  const items = [];
  let startKey;
  do {
    const page = await db.scan({ startKey });
    items.push(...page.items);
    startKey = page.lastKey || undefined;
  } while (startKey);
  return items;
}

async function balanceRoute(event, { db }) {
  const query = event.queryStringParameters || {};
  const items = await scanAll(db);
  return json(200, computeBalance(items, { employeeId: query.employee_id }));
}

/** Test entry point: CRUD + balance handler over an injected db (e.g. Fake_DB). */
export function createHandler(db, opts = {}) {
  const extraRoutes = [
    { method: 'GET', resource: '/time-off/balance', handler: balanceRoute },
    ...(opts.extraRoutes || []),
  ];
  return createCrudHandler(entityConfig, db, { ...opts, extraRoutes });
}

let live; // built on first invocation

/** Lambda entry point. */
export async function handler(event) {
  if (!live) {
    try {
      live = createHandler(dynamoDb(process.env.TABLE_NAME, entityConfig.idField));
    } catch (err) {
      // e.g. TABLE_NAME unset: answer 500 and retry the build on the next call.
      logError(err);
      return error(500, 'Internal server error');
    }
  }
  return live(event);
}
