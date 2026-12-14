// Pure CRUD core shared by every Entity_Function.
// All persistence goes through the injected `db` (DocumentClient adapter in Lambda,
// Fake_DB in tests), so this module loads under `node --test` with no AWS SDK.
//
// Routing table (event.httpMethod + event.resource):
//   GET    {basePath}        list (paginated for employees; whole table otherwise)
//   POST   {basePath}        create
//   GET    {basePath}/{id}   get one
//   PUT    {basePath}/{id}   update (merge)
//   DELETE {basePath}/{id}   delete
//   opts.extraRoutes         entity extensions (time-off balance, ticket comments)
//   other method, known path 405
import { randomUUID } from 'node:crypto';
import { HttpError, json, error, noContent, parseJsonObject, logError } from './http.mjs';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_CREATE_ATTEMPTS = 3;
const PAGINATED_ENTITIES = new Set(['employees']);

const defaultNow = () => new Date().toISOString();
const defaultNewId = () => randomUUID().replace(/-/g, '').slice(0, 8);

/**
 * @param {object} entityConfig  one Entity_Registry entry
 * @param {object} db            db interface (get/put/create/update/delete/scan/count)
 * @param {object} [opts]
 * @param {() => string} [opts.now]    ISO 8601 UTC clock
 * @param {() => string} [opts.newId]  random ID suffix generator
 * @param {Array<{method: string, resource: string,
 *   handler: (event: object, ctx: object) => Promise<object>}>} [opts.extraRoutes]
 *   checked before the base routes; ctx = { entityConfig, db, now, newId }
 * @returns {(event: object) => Promise<object>} API Gateway proxy handler
 */
export function createCrudHandler(entityConfig, db, opts = {}) {
  const { basePath, idField, listKey, idPrefix, required = [], defaults = {} } = entityConfig;
  const now = opts.now || defaultNow;
  const newId = opts.newId || defaultNewId;
  const extraRoutes = opts.extraRoutes || [];
  const paginated = PAGINATED_ENTITIES.has(entityConfig.key);
  const ctx = { entityConfig, db, now, newId };

  const routes = [
    ...extraRoutes.map((r) => ({ method: r.method.toUpperCase(), resource: r.resource, run: r.handler })),
    { method: 'GET', resource: basePath, run: list },
    { method: 'POST', resource: basePath, run: create },
    { method: 'GET', resource: 'item', run: getOne },
    { method: 'PUT', resource: 'item', run: update },
    { method: 'DELETE', resource: 'item', run: remove },
  ];

  // ---- route helpers -------------------------------------------------------

  // `{basePath}/{param}` with any single path-parameter name.
  const itemResource = new RegExp(`^${escapeRegExp(basePath)}/\\{([^/{}]+)\\}$`);

  function routeMatches(route, event) {
    const resource = event.resource;
    if (route.resource === 'item') return itemResource.test(resource || '');
    return route.resource === resource;
  }

  function itemId(event) {
    const m = itemResource.exec(event.resource || '');
    const params = event.pathParameters || {};
    const raw = (m && params[m[1]]) ?? params[idField] ?? params.id;
    if (typeof raw !== 'string' || raw === '') throw new HttpError(400, `Missing ${idField}`);
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }

  // ---- actions --------------------------------------------------------------

  async function list(event) {
    if (!paginated) {
      const items = [];
      let startKey;
      do {
        const page = await db.scan({ startKey });
        items.push(...page.items);
        startKey = page.lastKey || undefined;
      } while (startKey);
      return json(200, { [listKey]: items });
    }

    const query = event.queryStringParameters || {};
    const limit = parseLimit(query.limit);
    let startKey = query.next_token === undefined || query.next_token === null
      ? undefined
      : decodeToken(query.next_token, idField);

    // Collect limit + 1 items so `next_token` appears exactly when more items remain,
    // even if a single scan page stops short (e.g. DynamoDB's 1 MB page cap).
    const items = [];
    do {
      const page = await db.scan({ limit: limit + 1 - items.length, startKey });
      items.push(...page.items);
      startKey = page.lastKey || undefined;
    } while (startKey && items.length <= limit);

    const body = { [listKey]: items.slice(0, limit), total_count: await db.count() };
    if (items.length > limit) {
      body.next_token = encodeToken({ [idField]: items[limit - 1][idField] });
    }
    return json(200, body);
  }

  async function getOne(event) {
    const item = await db.get(itemId(event));
    if (!item) throw new HttpError(404, 'Item not found');
    return json(200, item);
  }

  async function create(event) {
    const body = parseJsonObject(event);
    const missing = required.filter((f) => isBlank(body[f]));
    if (missing.length > 0) {
      throw new HttpError(400, `Missing required fields: ${missing.join(', ')}`);
    }
    const ts = now();
    // Defaults go after the body so a null field in the body still gets its default.
    const base = { ...body, ...defaultsFor(body), created_at: ts, updated_at: ts };

    for (let attempt = 1; ; attempt += 1) {
      const item = { ...base, [idField]: idPrefix + newId() };
      try {
        await db.create(item);
        return json(201, item);
      } catch (err) {
        // ID collision: retry with a fresh ID, then give up as an unexpected error.
        if (err?.name !== 'ConditionalCheckFailedException' || attempt >= MAX_CREATE_ATTEMPTS) throw err;
      }
    }
  }

  async function update(event) {
    const id = itemId(event);
    const body = parseJsonObject(event);
    const stored = await db.get(id);
    if (!stored) throw new HttpError(404, 'Item not found');
    const item = { ...stored, ...body, [idField]: id, updated_at: now() };
    if ('created_at' in stored) item.created_at = stored.created_at;
    else delete item.created_at;
    await db.update(id, item);
    return json(200, item);
  }

  async function remove(event) {
    await db.delete(itemId(event));
    return noContent();
  }

  function defaultsFor(body) {
    const out = {};
    for (const [k, v] of Object.entries(defaults)) {
      if (body[k] === undefined || body[k] === null) out[k] = v;
    }
    return out;
  }

  // ---- entry point -------------------------------------------------------

  return async function handler(event = {}) {
    try {
      const method = String(event.httpMethod || '').toUpperCase();
      const onPath = routes.filter((r) => routeMatches(r, event));
      if (onPath.length === 0) throw new HttpError(404, 'Resource not found');
      const route = onPath.find((r) => r.method === method);
      if (!route) throw new HttpError(405, `Method ${method || '(none)'} not allowed`);
      return await route.run(event, ctx);
    } catch (err) {
      if (err instanceof HttpError) return error(err.statusCode, err.message);
      logError(err);
      return error(500, 'Internal server error');
    }
  };
}

// ---- pure helpers -----------------------------------------------------------

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '');
}

function parseLimit(raw) {
  if (raw === undefined || raw === null) return DEFAULT_LIMIT;
  const s = String(raw);
  const n = /^[0-9]+$/.test(s) ? Number(s) : NaN;
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw new HttpError(400, `limit must be an integer from 1 to ${MAX_LIMIT}`);
  }
  return n;
}

export function encodeToken(key) {
  return Buffer.from(JSON.stringify(key), 'utf8').toString('base64url');
}

export function decodeToken(token, idField) {
  const invalid = () => new HttpError(400, 'next_token is invalid');
  if (typeof token !== 'string' || !/^[A-Za-z0-9_-]+$/.test(token)) throw invalid();
  let key;
  try {
    key = JSON.parse(Buffer.from(token, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (key === null || typeof key !== 'object' || Array.isArray(key)) throw invalid();
  if (typeof key[idField] !== 'string' || key[idField] === '') throw invalid();
  return key;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
