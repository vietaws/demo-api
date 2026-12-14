// Property test for loadSettings precedence in js/settings.js. Dummy values only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_KEY, loadSettings } from '../js/settings.js';

const ITERATIONS = 200;

// mulberry32: small seeded PRNG so failures are reproducible (set PBT_SEED to replay).
function prng(seed) {
  let a = seed >>> 0;
  return function next() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const chance = (rand, p) => rand() < p;

function token(rand) {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const len = 1 + Math.floor(rand() * 12);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[Math.floor(rand() * chars.length)];
  return out;
}

// Empty about a third of the time so every precedence branch is exercised.
const maybeEmpty = (rand, make) => (chance(rand, 0.35) ? '' : make());
const genUrl = (rand) => `https://${token(rand)}.execute-api.ap-southeast-1.amazonaws.com/${token(rand)}/`;
const genRegion = (rand) => pick(rand, ['', 'ap-southeast-1', 'us-west-2', 'eu-central-1']);

/** Stored entry: either a settings object (present) or a raw value readStored treats as absent. */
function genStored(rand) {
  if (chance(rand, 0.5)) {
    const settings = {
      apiBaseUrl: maybeEmpty(rand, () => genUrl(rand)),
      region: genRegion(rand),
      clientId: maybeEmpty(rand, () => token(rand)),
      clientSecret: maybeEmpty(rand, () => token(rand)),
    };
    return { present: true, settings, raw: JSON.stringify(settings) };
  }
  const raw = pick(rand, [undefined, '', 'not-json{', '[]', 'null']);
  return { present: false, raw };
}

function genAppConfig(rand) {
  return {
    apiBaseUrl: maybeEmpty(rand, () => genUrl(rand)),
    region: genRegion(rand),
    userPoolId: maybeEmpty(rand, () => `ap-southeast-1_${token(rand)}`),
    clientId: maybeEmpty(rand, () => token(rand)),
  };
}

function expected(stored, appConfig) {
  if (stored.present) return stored.settings; // Req 22.5
  if (appConfig.apiBaseUrl && appConfig.clientId) {
    // Req 22.6
    return {
      apiBaseUrl: appConfig.apiBaseUrl,
      region: appConfig.region,
      clientId: appConfig.clientId,
      clientSecret: '',
    };
  }
  return null; // Req 22.7
}

// Feature: hr-demo-backend, Property 22: loadSettings precedence
// **Validates: Requirements 22.5, 22.6, 22.7**
test('Feature: hr-demo-backend, Property 22: loadSettings precedence', () => {
  const seed = process.env.PBT_SEED ? Number(process.env.PBT_SEED) : Date.now() >>> 0;
  const rand = prng(seed);
  for (let i = 0; i < ITERATIONS; i++) {
    const stored = genStored(rand);
    const appConfig = genAppConfig(rand);
    const storage = memoryStorage(stored.raw === undefined ? {} : { [SETTINGS_KEY]: stored.raw });
    const actual = loadSettings(storage, appConfig);
    try {
      assert.deepStrictEqual(actual, expected(stored, appConfig));
    } catch (err) {
      err.message =
        `Property 22 failed (seed=${seed}, iteration=${i})\n` +
        `stored=${JSON.stringify(stored)}\nappConfig=${JSON.stringify(appConfig)}\n` +
        err.message;
      throw err;
    }
  }
});
