// Authorized read-only GET wrapper for the API Gateway backend.
// Sends the Cognito ID or access token as a Bearer token, falls back to the other token type on 401,
// remembers the type that worked, and renews the Session when the token is about to expire.
// Never log or put tokens, headers, or settings values in error messages.

import { loadSettings, TOKEN_TYPE_KEY } from './settings.js';
import { loadSession, saveSession, renewSession, isExpiring } from './auth.js';

const TOKEN_TYPES = ['id', 'access'];
const PARSE_SNIPPET = 200;

export class ApiError extends Error {
  /**
   * @param {'network'|'unauthorized'|'forbidden'|'not_found'|'server'|'http'|'parse'} kind
   * @param {{status?: number, path: string, bodyMessage?: string}} info
   */
  constructor(kind, { status, path, bodyMessage } = {}) {
    const statusPart = status ? ` (${status})` : kind === 'network' ? ' (network error)' : '';
    const msgPart = bodyMessage ? `: ${bodyMessage}` : '';
    super(`GET ${path || ''} failed${statusPart}${msgPart}`);
    this.name = 'ApiError';
    this.kind = kind;
    if (status !== undefined) this.status = status;
    this.path = path || '';
    if (bodyMessage !== undefined) this.bodyMessage = bodyMessage;
  }
}

// ---------- URL helpers ----------

function stripLeadingSlash(path) {
  return String(path ?? '').replace(/^\/+/, '');
}

/** new URL(path without leading '/', baseUrl) + query params; undefined/null values are skipped. */
export function buildUrl(baseUrl, path, query) {
  const url = new URL(stripLeadingSlash(path), baseUrl);
  if (query && typeof query === 'object') {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined || value === null) continue;
      url.searchParams.append(key, String(value));
    }
  }
  return url.toString();
}

/** '/employees/{employee_id}' + {employee_id:'a/b'} -> 'employees/a%2Fb'. Throws if a parameter is missing. */
export function pathFor(template, params = {}) {
  const filled = String(template).replace(/\{([^}]+)\}/g, (_, name) => {
    const value = params ? params[name] : undefined;
    if (value === undefined || value === null) throw new Error(`Missing path parameter: ${name}`);
    return encodeURIComponent(String(value));
  });
  return stripLeadingSlash(filled);
}

// ---------- dependencies ----------

async function defaultRenew(settings, session) {
  const s = settings || loadSettings();
  const current = session || loadSession();
  const next = await renewSession(s, current);
  saveSession(next);
  return next;
}

const builtInDefaults = {
  fetchFn: (...args) => globalThis.fetch(...args),
  getSettings: () => loadSettings(),
  getSession: () => loadSession(),
  renew: defaultRenew,
  storage: undefined, // resolved lazily to globalThis.localStorage
  onSessionExpired: () => {},
};

let configured = { ...builtInDefaults };

/** Sets module-wide defaults (for example onSessionExpired from app.js). Partial objects are merged. */
export function configureApi(overrides = {}) {
  configured = { ...configured, ...overrides };
}

/** Restores built-in defaults. Mainly for tests. */
export function resetApiConfig() {
  configured = { ...builtInDefaults };
}

function resolveDeps(deps) {
  const d = { ...configured, ...(deps || {}) };
  if (!d.storage) d.storage = globalThis.localStorage;
  return d;
}

function readTokenType(storage) {
  try {
    const v = storage && storage.getItem(TOKEN_TYPE_KEY);
    return TOKEN_TYPES.includes(v) ? v : 'id';
  } catch {
    return 'id';
  }
}

function writeTokenType(storage, type) {
  try {
    if (storage) storage.setItem(TOKEN_TYPE_KEY, type);
  } catch {
    // storage unavailable; ignore
  }
}

function tokenOf(session, type) {
  return type === 'access' ? session.accessToken : session.idToken;
}

function tokenExpiring(session, type) {
  const exp = type === 'access' ? session.accessExp : session.idExp;
  return isExpiring(typeof exp === 'number' ? exp : tokenOf(session, type));
}

function kindForStatus(status) {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status >= 500) return 'server';
  return 'http';
}

function messageFromBody(text) {
  if (!text) return undefined;
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!body || typeof body !== 'object') return undefined;
  for (const key of ['message', 'Message']) {
    if (typeof body[key] === 'string' && body[key]) return body[key];
  }
  const err = body.error;
  if (typeof err === 'string' && err) return err;
  if (err && typeof err === 'object') {
    const m = err.message || err.Message;
    if (typeof m === 'string' && m) return m;
  }
  return undefined;
}

async function readText(res) {
  try {
    return typeof res.text === 'function' ? await res.text() : '';
  } catch {
    return '';
  }
}

// ---------- apiGet ----------

/**
 * Authorized GET. Returns parsed JSON (null for an empty 2xx body). Throws ApiError.
 * @param {string} path  relative path, leading '/' optional (e.g. 'employees')
 * @param {Record<string,string|number|undefined|null>} [query]
 * @param {Partial<typeof builtInDefaults>} [deps]
 */
export async function apiGet(path, query, deps) {
  const d = resolveDeps(deps);
  const rel = stripLeadingSlash(path);
  let expiredNotified = false;

  const expire = () => {
    if (!expiredNotified) {
      expiredNotified = true;
      try {
        d.onSessionExpired();
      } catch {
        // caller's handler failed; still report unauthorized
      }
    }
    return new ApiError('unauthorized', { status: 401, path: rel });
  };

  const settings = d.getSettings();
  let session = d.getSession();
  if (!settings || !settings.apiBaseUrl || !session) throw expire();

  const url = buildUrl(settings.apiBaseUrl, rel, query);

  const renewOrExpire = async () => {
    let next;
    try {
      next = await d.renew(settings, session);
    } catch {
      next = null;
    }
    if (!next) throw expire();
    session = next;
  };

  const attempt = async (type) => {
    if (tokenExpiring(session, type)) await renewOrExpire();
    const token = tokenOf(session, type);
    try {
      return await d.fetchFn(url, {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
      });
    } catch {
      throw new ApiError('network', { path: rel });
    }
  };

  const preferred = readTokenType(d.storage);
  const other = preferred === 'id' ? 'access' : 'id';

  let usedType = preferred;
  let res = await attempt(preferred);
  if (res.status === 401) {
    usedType = other;
    res = await attempt(other);
    if (res.status === 401) {
      // Both token types rejected: renew once and retry with the preferred type.
      await renewOrExpire();
      usedType = preferred;
      res = await attempt(preferred);
      if (res.status === 401) throw expire();
    }
  }

  const text = await readText(res);

  if (!res.ok) {
    throw new ApiError(kindForStatus(res.status), {
      status: res.status,
      path: rel,
      bodyMessage: messageFromBody(text),
    });
  }

  writeTokenType(d.storage, usedType);

  if (!text || !text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError('parse', { status: res.status, path: rel, bodyMessage: text.slice(0, PARSE_SNIPPET) });
  }
}
