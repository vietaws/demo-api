// Seeded PRNG, a forAll runner, and generators for the backend property tests.
// Dependency-free so the repo keeps zero npm dependencies. A generator is a function
// `(rng) => value`; `forAll` calls it once per run with a shared seeded `rng`.
//
// Replay a failure with the seed it reports: PBT_SEED=<seed> node --test tests/<file>
import { ENTITIES, byKey } from '../../infra/lambda/entities.mjs';

// ---------------------------------------------------------------------------
// PRNG

// mulberry32: fast 32-bit seeded PRNG returning floats in [0, 1).
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Seeded random source with small helpers. */
export function createRng(seed) {
  const next = mulberry32(seed);
  const rng = {
    seed: seed >>> 0,
    next,
    /** Integer in [min, max], inclusive. */
    int: (min, max) => min + Math.floor(next() * (max - min + 1)),
    /** True with probability p. */
    bool: (p = 0.5) => next() < p,
    pick: (list) => list[Math.floor(next() * list.length)],
    /** Random subset of list (order kept), size in [min, max]. */
    subset: (list, min = 0, max = list.length) => {
      const size = rng.int(Math.min(min, list.length), Math.min(max, list.length));
      const pool = [...list];
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      const chosen = new Set(pool.slice(0, size));
      return list.filter((x) => chosen.has(x));
    },
  };
  return rng;
}

function resolveSeed(seed) {
  if (Number.isInteger(seed)) return seed >>> 0;
  const env = globalThis.process?.env?.PBT_SEED;
  if (env !== undefined && env !== '' && Number.isFinite(Number(env))) return Number(env) >>> 0;
  return Math.floor(Math.random() * 2 ** 32) >>> 0;
}

function describe(value) {
  try {
    const text = JSON.stringify(value, (_k, v) => (v === undefined ? '<undefined>' : v));
    return text === undefined ? String(value) : text;
  } catch {
    return String(value);
  }
}

// ---------------------------------------------------------------------------
// Runner

/**
 * Run `fn(input, rng)` on `runs` inputs drawn from `gen`. `fn` may be async; a run
 * fails when `fn` throws, rejects, or returns `false`. On failure this rejects with an
 * Error naming the seed, the run number, and the failing input (captured before `fn`
 * runs, so mutation inside `fn` does not hide it). Seed precedence: `seed` option,
 * then the PBT_SEED environment variable, then a random seed.
 *
 * @returns {Promise<{ seed: number, runs: number }>}
 */
export async function forAll(gen, fn, { runs = 100, seed } = {}) {
  const usedSeed = resolveSeed(seed);
  const rng = createRng(usedSeed);
  for (let run = 1; run <= runs; run++) {
    const input = gen(rng);
    const shown = describe(input);
    let cause;
    try {
      if ((await fn(input, rng)) === false) cause = new Error('property returned false');
    } catch (err) {
      cause = err;
    }
    if (cause) {
      const reason = cause instanceof Error ? cause.message : String(cause);
      const err = new Error(
        `Property failed on run ${run}/${runs} (seed ${usedSeed}; replay with PBT_SEED=${usedSeed})\n` +
          `Input: ${shown}\n` +
          `Cause: ${reason}`,
        { cause },
      );
      err.seed = usedSeed;
      err.run = run;
      err.input = input;
      throw err;
    }
  }
  return { seed: usedSeed, runs };
}

// ---------------------------------------------------------------------------
// Combinators

export const constant = (value) => () => value;
export const oneOf = (...gens) => (rng) => rng.pick(gens)(rng);
export const arrayOf = (gen, { min = 0, max = 8 } = {}) => (rng) =>
  Array.from({ length: rng.int(min, max) }, () => gen(rng));

// ---------------------------------------------------------------------------
// Strings

// Letters, digits, punctuation, JSON-sensitive characters, and some non-ASCII
// (including a surrogate pair) so encoding and escaping paths get exercised.
const DEFAULT_ALPHABET = [
  ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  ...' -_.,:;!?@#$%&*()[]{}<>/\\\'"`~+=|',
  'é', 'ñ', 'ß', 'Ω', 'đ', 'ư', '中', '文', '🙂',
];

// Every character here is removed by String.prototype.trim().
export const WHITESPACE = [' ', '\t', '\n', '\r', '\v', '\f', '\u00a0', '\u2003', '\u3000', '\ufeff'];

/** Arbitrary string; `alphabet` is an array of characters (code points). */
export function genString(rng, { min = 0, max = 16, alphabet = DEFAULT_ALPHABET } = {}) {
  const len = rng.int(min, max);
  let out = '';
  for (let i = 0; i < len; i++) out += rng.pick(alphabet);
  return out;
}

/** String with at least one non-whitespace character, so `trim()` leaves it non-empty. */
export function genNonBlankString(rng, opts = {}) {
  const core = rng.pick(DEFAULT_ALPHABET.filter((c) => c.trim() !== ''));
  const s = genString(rng, { ...opts, min: 0, max: Math.max(0, (opts.max ?? 16) - 1) });
  const at = rng.int(0, s.length);
  return s.slice(0, at) + core + s.slice(at);
}

/** Whitespace-only string (length >= min, default 1). */
export function genWhitespace(rng, { min = 1, max = 6 } = {}) {
  return genString(rng, { min, max, alphabet: WHITESPACE });
}

/** Blank value for a required field: empty or whitespace-only. */
export const genBlank = (rng) => genWhitespace(rng, { min: 0, max: 6 });

const ID_CHARS = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];

/** ID-like string, e.g. genId(rng, 'EMP-') -> 'EMP-7Q2K9X'. */
export function genId(rng, prefix = '') {
  return prefix + genString(rng, { min: 4, max: 12, alphabet: ID_CHARS });
}

// ---------------------------------------------------------------------------
// JSON values

const KEY_ALPHABET = [...'abcdefghijklmnopqrstuvwxyz_0123456789'];
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function genKey(rng) {
  let key;
  do key = genString(rng, { min: 1, max: 10, alphabet: KEY_ALPHABET });
  while (FORBIDDEN_KEYS.has(key));
  return key;
}

/** Finite JSON number (never -0, so values survive a JSON round trip unchanged). */
export function genNumber(rng) {
  const n = rng.bool() ? rng.int(-1e6, 1e6) : Math.round((rng.next() * 2e6 - 1e6) * 1000) / 1000;
  return n === 0 ? 0 : n;
}

/** Any JSON value: null, boolean, number, string, array, or object, nested up to `depth`. */
export function genJsonValue(rng, depth = 3) {
  const kinds = depth > 0 ? 6 : 4;
  switch (rng.int(0, kinds - 1)) {
    case 0: return null;
    case 1: return rng.bool();
    case 2: return genNumber(rng);
    case 3: return genString(rng);
    case 4: return Array.from({ length: rng.int(0, 4) }, () => genJsonValue(rng, depth - 1));
    default: return genJsonObject(rng, depth - 1);
  }
}

/** Plain JSON object with 0-5 keys. */
export function genJsonObject(rng, depth = 2) {
  const obj = {};
  const size = rng.int(0, 5);
  for (let i = 0; i < size; i++) obj[genKey(rng)] = genJsonValue(rng, depth);
  return obj;
}

// ---------------------------------------------------------------------------
// Per-entity request bodies

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** ISO calendar date YYYY-MM-DD between 2024 and 2026. */
export function genDate(rng) {
  return `${rng.int(2024, 2026)}-${pad(rng.int(1, 12))}-${pad(rng.int(1, 28))}`;
}

/** ISO 8601 UTC date-time. */
export function genDateTime(rng) {
  return `${genDate(rng)}T${pad(rng.int(0, 23))}:${pad(rng.int(0, 59))}:00Z`;
}

/** Fictional email on example.com or cloud.vn. */
export function genEmail(rng) {
  const local = genString(rng, { min: 1, max: 10, alphabet: [...'abcdefghijklmnopqrstuvwxyz0123456789'] });
  return `${local}@${rng.pick(['example.com', 'cloud.vn'])}`;
}

export const TIME_OFF_TYPES = ['vacation', 'sick', 'personal'];

// Valid, non-blank value for a field, shaped by the api-schema.json type/format.
function genFieldValue(rng, field) {
  if (field === 'to') return arrayOf(genEmail, { min: 1, max: 3 })(rng);
  if (field === 'email') return genEmail(rng);
  if (field.endsWith('_date')) return genDate(rng);
  if (field.endsWith('_time')) return genDateTime(rng);
  if (field === 'type') return rng.pick(TIME_OFF_TYPES);
  if (field === 'employee_id') return genId(rng, 'EMP-');
  return genNonBlankString(rng, { max: 24 });
}

const OPTIONAL_FIELDS = {
  employees: ['position'],
  'job-listings': [],
  'time-off': ['employee_id'],
  tickets: ['priority', 'employee_id'],
  emails: [],
  calendar: ['location'],
};

// Keys the server owns; extras never use them, so tests can predict the stored item.
const SERVER_KEYS = new Set(['created_at', 'updated_at', 'status', 'comments']);

function resolveEntity(entity) {
  const cfg = typeof entity === 'string' ? byKey(entity) : entity;
  if (!cfg) throw new TypeError(`Unknown entity: ${entity}`);
  return cfg;
}

/**
 * Generator of valid create bodies for `entity` (registry object or key): every
 * required field holds a non-blank value; optional fields appear at random.
 * With `extras: true`, bodies may also carry unknown fields and a client-supplied
 * ID field (which the server must ignore).
 */
export function genValidBody(entity, { extras = false } = {}) {
  const cfg = resolveEntity(entity);
  const optional = OPTIONAL_FIELDS[cfg.key] ?? [];
  return (rng) => {
    const body = {};
    for (const field of cfg.required) body[field] = genFieldValue(rng, field);
    for (const field of optional) if (rng.bool()) body[field] = genFieldValue(rng, field);
    if (extras) {
      const count = rng.int(0, 3);
      for (let i = 0; i < count; i++) {
        const key = `x_${genKey(rng)}`;
        if (!SERVER_KEYS.has(key)) body[key] = genJsonValue(rng, 2);
      }
      if (rng.bool()) body[cfg.idField] = genId(rng, rng.bool() ? cfg.idPrefix : '');
    }
    return body;
  };
}

/** Pick a registry entity. */
export const genEntity = (rng) => rng.pick(ENTITIES);

// ---------------------------------------------------------------------------
// Malformed bodies

const MALFORMED_FIXED = [
  null, '', ' ', 'not json', '{', '}', '{"a":}', "{'a':1}", '{"a":1,}', 'undefined', 'NaN',
  '[]', '[1,2,3]', '[{"a":1}]', 'null', 'true', 'false', '0', '42', '-1.5', '"text"', '""',
];

function isJsonObjectText(text) {
  try {
    const v = JSON.parse(text);
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  } catch {
    return false;
  }
}

/**
 * Proxy-event body that is not a JSON object: null/absent, empty, invalid JSON, or valid
 * JSON whose value is an array, string, number, boolean, or null.
 */
export function genMalformedBody(rng) {
  switch (rng.int(0, 2)) {
    case 0: return rng.pick(MALFORMED_FIXED);
    case 1: {
      // Valid JSON, wrong type.
      let v;
      do v = genJsonValue(rng, 2);
      while (v !== null && typeof v === 'object' && !Array.isArray(v));
      return JSON.stringify(v);
    }
    default: {
      // Random text; fall back to a fixed sample if it happens to be an object.
      const s = genString(rng, { min: 0, max: 20 });
      return isJsonObjectText(s) ? 'not json' : s;
    }
  }
}

// ---------------------------------------------------------------------------
// Tokens and HTTP methods

const B64URL = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'];

/** JWT-shaped bearer token (header.payload.signature), long enough to spot in output. */
export function genToken(rng) {
  const seg = (min, max) => genString(rng, { min, max, alphabet: B64URL });
  return `eyJ${seg(10, 30)}.eyJ${seg(20, 60)}.${seg(20, 43)}`;
}

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

/** HTTP method from `methods` (default: all of HTTP_METHODS). */
export function genMethod(rng, methods = HTTP_METHODS) {
  return rng.pick(methods);
}
