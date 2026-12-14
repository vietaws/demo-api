// Property test for js/auth.js: SECRET_HASH presence tracks the client secret.
// Dummy values only; never real connection details. No npm dependencies.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signIn, renewSession, secretHash } from '../js/auth.js';

// ---------- seeded PRNG (mulberry32) ----------

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ALPHABET = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_+/= .@';

function genString(rand, min, max) {
  const len = min + Math.floor(rand() * (max - min + 1));
  let s = '';
  for (let i = 0; i < len; i++) s += ALPHABET[Math.floor(rand() * ALPHABET.length)];
  return s;
}

/** Empty-ish secrets (null, undefined, '', missing key) or a non-empty string. */
function genSettings(rand) {
  const settings = {
    apiBaseUrl: 'https://abc123.execute-api.us-west-2.amazonaws.com/prod/',
    region: 'us-west-2',
    clientId: genString(rand, 1, 26),
  };
  const pick = rand();
  if (pick < 0.125) settings.clientSecret = null;
  else if (pick < 0.25) settings.clientSecret = undefined;
  else if (pick < 0.375) settings.clientSecret = '';
  else if (pick < 0.5) {
    // key absent
  } else settings.clientSecret = genString(rand, 1, 40);
  return settings;
}

// ---------- fake tokens and stub fetch ----------

const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
const jwt = (payload) => `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.dummysig`;
const EXP = Math.floor(Date.now() / 1000) + 3600;

function tokensFor(username) {
  return {
    IdToken: jwt({ sub: 'dummy-sub', 'cognito:username': username, email: 'test.user@example.com', exp: EXP }),
    AccessToken: jwt({ sub: 'dummy-sub', username, exp: EXP }),
  };
}

function stubFetch(username) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push(JSON.parse(init.body));
    const result = { ...tokensFor(username), ExpiresIn: 3600, TokenType: 'Bearer', RefreshToken: 'dummy-refresh-token' };
    return new Response(JSON.stringify({ AuthenticationResult: result }), {
      status: 200,
      headers: { 'Content-Type': 'application/x-amz-json-1.1' },
    });
  };
  fn.calls = calls;
  return fn;
}

async function checkParams(body, flow, settings, hashUser) {
  assert.equal(body.AuthFlow, flow);
  const params = body.AuthParameters;
  const expectHash = String(settings.clientSecret ?? '') !== '';
  assert.equal(Object.hasOwn(params, 'SECRET_HASH'), expectHash, `${flow}: SECRET_HASH presence`);
  if (expectHash) {
    assert.equal(params.SECRET_HASH, await secretHash(settings.clientSecret, hashUser, settings.clientId));
  }
}

// ---------- property ----------

const ITERATIONS = 150;

test('Feature: hr-demo-backend, Property 23: SECRET_HASH presence tracks the client secret', async () => {
  const seed = Number(process.env.PBT_SEED) || (Date.now() >>> 0);
  const rand = mulberry32(seed);
  let sawWith = 0;
  let sawWithout = 0;

  for (let i = 0; i < ITERATIONS; i++) {
    const settings = genSettings(rand);
    const username = genString(rand, 1, 20).trim() || 'user';
    const input = { iteration: i, settings: { ...settings, clientSecret: settings.clientSecret }, username };
    try {
      // USER_PASSWORD_AUTH (Requirement 23.1, 23.2)
      const signInFetch = stubFetch(username);
      await signIn(settings, username, 'DummyPassw0rd!', signInFetch);
      assert.equal(signInFetch.calls.length, 1);
      await checkParams(signInFetch.calls[0], 'USER_PASSWORD_AUTH', settings, username);

      // REFRESH_TOKEN_AUTH (Requirement 23.1, 23.2)
      const t = tokensFor(username);
      const session = { idToken: t.IdToken, accessToken: t.AccessToken, refreshToken: 'dummy-refresh-token', username };
      const renewFetch = stubFetch(username);
      await renewSession(settings, session, renewFetch);
      assert.equal(renewFetch.calls.length, 1);
      await checkParams(renewFetch.calls[0], 'REFRESH_TOKEN_AUTH', settings, username);
    } catch (err) {
      err.message = `Property 23 failed (seed=${seed}) on input ${JSON.stringify(input)}: ${err.message}`;
      throw err;
    }
    if (String(settings.clientSecret ?? '') !== '') sawWith++;
    else sawWithout++;
  }

  // Both branches must have been exercised.
  assert.ok(sawWith > 0 && sawWithout > 0, `seed=${seed}: generator covered with=${sawWith}, without=${sawWithout}`);
});
