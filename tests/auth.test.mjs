// Unit tests for js/auth.js. Dummy values only; never real connection details.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  SESSION_KEY,
  AuthError,
  secretHash,
  decodeJwt,
  isExpiring,
  displayName,
  signIn,
  renewSession,
  loadSession,
  saveSession,
  clearSession,
} from '../js/auth.js';

// ---------- helpers ----------

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    removeItem: (k) => data.delete(k),
    get size() {
      return data.size;
    },
  };
}

const b64url = (obj) => Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');

/** Hand-built unsigned JWT (header.payload.signature). */
function jwt(payload) {
  return `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url(payload)}.dummysig`;
}

const SETTINGS = Object.freeze({
  apiBaseUrl: 'https://abc123.execute-api.us-west-2.amazonaws.com/prod/',
  region: 'us-west-2',
  clientId: 'dummyclientid123',
  clientSecret: 'dummysecret456',
});
const PASSWORD = 'DummyPassw0rd!';

/** Stub fetch that records calls and returns a JSON Response, or rejects. */
function stubFetch(status, body, { reject = false } = {}) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: init && init.body ? JSON.parse(init.body) : undefined });
    if (reject) throw new TypeError('Failed to fetch');
    const text = typeof body === 'string' ? body : JSON.stringify(body);
    return new Response(text, { status, headers: { 'Content-Type': 'application/x-amz-json-1.1' } });
  };
  fn.calls = calls;
  return fn;
}

function assertNoSecrets(err) {
  for (const s of [PASSWORD, SETTINGS.clientSecret]) {
    assert.ok(!String(err.message).includes(s), 'error message must not include secrets');
    assert.ok(!String(err.userMessage).includes(s), 'userMessage must not include secrets');
  }
}

async function expectAuthError(promise, check) {
  await assert.rejects(promise, (err) => {
    assert.ok(err instanceof AuthError, `expected AuthError, got ${err && err.name}`);
    assertNoSecrets(err);
    check(err);
    return true;
  });
}

const NOW_S = 1_700_000_000;
const ID_CLAIMS = {
  sub: 'aaaa-bbbb-sub',
  email: 'test.user@example.com',
  'cognito:username': 'aaaa-bbbb-sub',
  exp: NOW_S + 3600,
};
const ACCESS_CLAIMS = { sub: 'aaaa-bbbb-sub', username: 'aaaa-bbbb-sub', exp: NOW_S + 1800 };

// ---------- secretHash ----------

describe('secretHash', () => {
  test('matches HMAC-SHA256 reference vector for dummy values', async () => {
    // Independent reference: same as
    // echo -n "testuserclient123" | openssl dgst -sha256 -hmac "secret456" -binary | openssl enc -base64
    // Literal computed with node:crypto createHmac (openssl was unavailable); also cross-checked at runtime.
    const expected = '8/Yhmn+D5WWpokviJc87gBuEnyPis7cM/GXZqVnIcVE=';
    assert.equal(createHmac('sha256', 'secret456').update('testuserclient123').digest('base64'), expected);
    assert.equal(await secretHash('secret456', 'testuser', 'client123'), expected);
  });

  test('changes when username or client ID changes', async () => {
    const a = await secretHash('secret456', 'testuser', 'client123');
    assert.notEqual(await secretHash('secret456', 'otheruser', 'client123'), a);
    assert.notEqual(await secretHash('secret456', 'testuser', 'client124'), a);
  });
});

// ---------- decodeJwt ----------

describe('decodeJwt', () => {
  test('decodes base64url payload with UTF-8 and -/_ characters', () => {
    let token = null;
    let payload = null;
    for (let i = 0; i < 300 && !token; i++) {
      const candidate = { sub: 'u1', name: 'Nguyễn Văn Ä', note: '~?>ÿ'.repeat(3) + 'x'.repeat(i % 7), n: i };
      const seg = b64url(candidate);
      if (seg.includes('-') && seg.includes('_')) {
        token = `${b64url({ alg: 'none' })}.${seg}.sig`;
        payload = candidate;
      }
    }
    assert.ok(token, 'test setup: could not build a payload segment containing both - and _');
    assert.ok(!token.split('.')[1].includes('='), 'base64url segment has no padding');
    assert.deepEqual(decodeJwt(token), payload);
  });

  test('returns null for unreadable input', () => {
    assert.equal(decodeJwt(undefined), null);
    assert.equal(decodeJwt(''), null);
    assert.equal(decodeJwt('onlyonepart'), null);
    assert.equal(decodeJwt('a..c'), null);
    assert.equal(decodeJwt('a.!!!not-base64!!!.c'), null);
    assert.equal(decodeJwt(`a.${Buffer.from('not json').toString('base64url')}.c`), null);
    assert.equal(decodeJwt(`a.${b64url([1, 2])}.c`), null);
  });
});

// ---------- isExpiring ----------

describe('isExpiring', () => {
  const nowMs = NOW_S * 1000;

  test('exactly 60 s left counts as expiring', () => {
    assert.equal(isExpiring(NOW_S + 60, nowMs), true);
    assert.equal(isExpiring(jwt({ exp: NOW_S + 60 }), nowMs), true);
  });

  test('61 s left is not expiring', () => {
    assert.equal(isExpiring(NOW_S + 61, nowMs), false);
    assert.equal(isExpiring(jwt({ exp: NOW_S + 61 }), nowMs), false);
  });

  test('past expiry is expiring', () => {
    assert.equal(isExpiring(NOW_S - 1, nowMs), true);
    assert.equal(isExpiring(jwt({ exp: NOW_S - 3600 }), nowMs), true);
  });

  test('unreadable token or missing exp is expiring', () => {
    assert.equal(isExpiring('garbage', nowMs), true);
    assert.equal(isExpiring(undefined, nowMs), true);
    assert.equal(isExpiring(jwt({ sub: 'x' }), nowMs), true);
    assert.equal(isExpiring(Number.NaN, nowMs), true);
  });
});

// ---------- displayName ----------

describe('displayName', () => {
  test('uses email claim first', () => {
    const s = { idToken: jwt(ID_CLAIMS), accessToken: jwt(ACCESS_CLAIMS), username: 'stored' };
    assert.equal(displayName(s), 'test.user@example.com');
  });

  test('falls back to cognito:username', () => {
    const s = { idToken: jwt({ 'cognito:username': 'cog-user' }), accessToken: jwt({}), username: 'stored' };
    assert.equal(displayName(s), 'cog-user');
  });

  test('falls back to stored username', () => {
    const s = { idToken: jwt({}), accessToken: jwt({}), username: 'stored' };
    assert.equal(displayName(s), 'stored');
  });

  test('returns empty string without a session', () => {
    assert.equal(displayName(null), '');
  });
});

// ---------- signIn ----------

describe('signIn', () => {
  const okBody = {
    AuthenticationResult: {
      IdToken: jwt(ID_CLAIMS),
      AccessToken: jwt(ACCESS_CLAIMS),
      RefreshToken: 'dummy-refresh-token',
      ExpiresIn: 3600,
      TokenType: 'Bearer',
    },
  };

  test('sends USER_PASSWORD_AUTH request to the regional Cognito endpoint', async () => {
    const fetchFn = stubFetch(200, okBody);
    await signIn(SETTINGS, 'testuser', PASSWORD, fetchFn);

    assert.equal(fetchFn.calls.length, 1);
    const { url, init, body } = fetchFn.calls[0];
    assert.equal(url, 'https://cognito-idp.us-west-2.amazonaws.com/');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['X-Amz-Target'], 'AWSCognitoIdentityProviderService.InitiateAuth');
    assert.equal(init.headers['Content-Type'], 'application/x-amz-json-1.1');
    assert.deepEqual(body, {
      AuthFlow: 'USER_PASSWORD_AUTH',
      ClientId: SETTINGS.clientId,
      AuthParameters: {
        USERNAME: 'testuser',
        PASSWORD,
        SECRET_HASH: await secretHash(SETTINGS.clientSecret, 'testuser', SETTINGS.clientId),
      },
    });
  });

  test('maps AuthenticationResult to a Session without the password', async () => {
    const session = await signIn(SETTINGS, 'testuser', PASSWORD, stubFetch(200, okBody));
    assert.deepEqual(session, {
      idToken: okBody.AuthenticationResult.IdToken,
      accessToken: okBody.AuthenticationResult.AccessToken,
      refreshToken: 'dummy-refresh-token',
      idExp: ID_CLAIMS.exp,
      accessExp: ACCESS_CLAIMS.exp,
      username: 'aaaa-bbbb-sub',
      displayName: 'test.user@example.com',
    });
    assert.ok(!('password' in session));
    assert.ok(!JSON.stringify(session).includes(PASSWORD));
    assert.ok(!JSON.stringify(session).includes(SETTINGS.clientSecret));
  });

  test('NotAuthorizedException (bad password) shows the Cognito message', async () => {
    const fetchFn = stubFetch(400, { __type: 'NotAuthorizedException', message: 'Incorrect username or password.' });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'NotAuthorizedException');
      assert.equal(err.userMessage, 'Incorrect username or password.');
    });
  });

  test('NotAuthorizedException (flow not enabled) explains the app client setting', async () => {
    const fetchFn = stubFetch(400, {
      __type: 'NotAuthorizedException',
      message: 'USER_PASSWORD_AUTH flow not enabled for this client',
    });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'NotAuthorizedException');
      assert.match(err.userMessage, /doesn't allow username\/password sign-in/);
      assert.match(err.userMessage, /ALLOW_USER_PASSWORD_AUTH/);
    });
  });

  test('NotAuthorizedException (secret hash) points to Settings', async () => {
    const fetchFn = stubFetch(400, {
      __type: 'NotAuthorizedException',
      message: 'Unable to verify secret hash for client dummyclientid123',
    });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'NotAuthorizedException');
      assert.equal(err.userMessage, "Client Secret doesn't match the Client ID. Check Settings.");
    });
  });

  test('prefixed __type is stripped and settings hint is added', async () => {
    const fetchFn = stubFetch(400, {
      __type: 'com.amazonaws.cognito.identity.idp.model#ResourceNotFoundException',
      message: 'User pool client dummyclientid123 does not exist.',
    });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'ResourceNotFoundException');
      assert.equal(
        err.userMessage,
        'User pool client dummyclientid123 does not exist. Check Client ID, Client Secret and region in Settings.',
      );
    });
  });

  test('InvalidParameterException adds the settings hint', async () => {
    const fetchFn = stubFetch(400, { __type: 'InvalidParameterException', message: 'Missing required parameter' });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'InvalidParameterException');
      assert.equal(err.userMessage, 'Missing required parameter. Check Client ID, Client Secret and region in Settings.');
    });
  });

  test('ChallengeName is reported as unsupported', async () => {
    const fetchFn = stubFetch(200, { ChallengeName: 'NEW_PASSWORD_REQUIRED', Session: 'dummy-session', ChallengeParameters: {} });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'ChallengeNotSupported');
      assert.equal(err.userMessage, "Sign-in needs NEW_PASSWORD_REQUIRED, which this app doesn't support.");
    });
  });

  test('network failure reports the region', async () => {
    const fetchFn = stubFetch(0, null, { reject: true });
    await expectAuthError(signIn(SETTINGS, 'testuser', PASSWORD, fetchFn), (err) => {
      assert.equal(err.code, 'NetworkError');
      assert.equal(err.userMessage, 'Could not reach Cognito in region us-west-2. Check the region.');
    });
  });
});

// ---------- renewSession ----------

describe('renewSession', () => {
  const newId = jwt({ ...ID_CLAIMS, exp: NOW_S + 7200 });
  const newAccess = jwt({ ...ACCESS_CLAIMS, exp: NOW_S + 7200 });
  const renewBody = { AuthenticationResult: { IdToken: newId, AccessToken: newAccess, ExpiresIn: 3600 } };

  function oldSession(idClaims, accessClaims) {
    return {
      idToken: jwt(idClaims),
      accessToken: jwt(accessClaims),
      refreshToken: 'old-refresh-token',
      idExp: NOW_S,
      accessExp: NOW_S,
      username: 'entered-name',
      displayName: 'x',
    };
  }

  test('sends REFRESH_TOKEN_AUTH with access token username in SECRET_HASH and keeps refresh token', async () => {
    const fetchFn = stubFetch(200, renewBody);
    const session = oldSession(
      { 'cognito:username': 'id-username', sub: 'id-sub', email: 'test.user@example.com' },
      { username: 'access-username', sub: 'access-sub' },
    );
    const renewed = await renewSession(SETTINGS, session, fetchFn);

    const { url, init, body } = fetchFn.calls[0];
    assert.equal(url, 'https://cognito-idp.us-west-2.amazonaws.com/');
    assert.equal(init.method, 'POST');
    assert.equal(init.headers['X-Amz-Target'], 'AWSCognitoIdentityProviderService.InitiateAuth');
    assert.deepEqual(body, {
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: SETTINGS.clientId,
      AuthParameters: {
        REFRESH_TOKEN: 'old-refresh-token',
        SECRET_HASH: await secretHash(SETTINGS.clientSecret, 'access-username', SETTINGS.clientId),
      },
    });
    assert.equal(renewed.refreshToken, 'old-refresh-token');
    assert.equal(renewed.idToken, newId);
    assert.equal(renewed.accessToken, newAccess);
    assert.equal(renewed.idExp, NOW_S + 7200);
    assert.equal(renewed.accessExp, NOW_S + 7200);
  });

  test('falls back to ID token cognito:username', async () => {
    const fetchFn = stubFetch(200, renewBody);
    await renewSession(SETTINGS, oldSession({ 'cognito:username': 'id-username', sub: 'id-sub' }, { sub: 'access-sub' }), fetchFn);
    assert.equal(
      fetchFn.calls[0].body.AuthParameters.SECRET_HASH,
      await secretHash(SETTINGS.clientSecret, 'id-username', SETTINGS.clientId),
    );
  });

  test('falls back to sub', async () => {
    const fetchFn = stubFetch(200, renewBody);
    await renewSession(SETTINGS, oldSession({ sub: 'the-sub' }, { sub: 'the-sub' }), fetchFn);
    assert.equal(
      fetchFn.calls[0].body.AuthParameters.SECRET_HASH,
      await secretHash(SETTINGS.clientSecret, 'the-sub', SETTINGS.clientId),
    );
  });

  test('without a refresh token throws NoRefreshToken and calls nothing', async () => {
    const fetchFn = stubFetch(200, renewBody);
    await expectAuthError(renewSession(SETTINGS, { idToken: 'a', accessToken: 'b' }, fetchFn), (err) => {
      assert.equal(err.code, 'NoRefreshToken');
    });
    assert.equal(fetchFn.calls.length, 0);
  });

  test('Cognito rejection surfaces as AuthError', async () => {
    const fetchFn = stubFetch(400, { __type: 'NotAuthorizedException', message: 'Refresh Token has expired' });
    await expectAuthError(renewSession(SETTINGS, oldSession(ID_CLAIMS, ACCESS_CLAIMS), fetchFn), (err) => {
      assert.equal(err.code, 'NotAuthorizedException');
      assert.ok(!err.userMessage.includes('old-refresh-token'));
    });
  });
});

// ---------- session storage ----------

describe('session storage', () => {
  const session = {
    idToken: jwt(ID_CLAIMS),
    accessToken: jwt(ACCESS_CLAIMS),
    refreshToken: 'dummy-refresh-token',
    idExp: ID_CLAIMS.exp,
    accessExp: ACCESS_CLAIMS.exp,
    username: 'aaaa-bbbb-sub',
    displayName: 'test.user@example.com',
  };

  test('save then load round-trips under SESSION_KEY', () => {
    const storage = memoryStorage();
    saveSession(session, storage);
    assert.equal(SESSION_KEY, 'hrviewer.session');
    assert.ok(storage.getItem(SESSION_KEY));
    assert.deepEqual(loadSession(storage), session);
  });

  test('clear removes the session', () => {
    const storage = memoryStorage();
    saveSession(session, storage);
    clearSession(storage);
    assert.equal(storage.getItem(SESSION_KEY), null);
    assert.equal(loadSession(storage), null);
  });

  test('load returns null for missing, malformed, or incomplete data', () => {
    assert.equal(loadSession(memoryStorage()), null);
    assert.equal(loadSession(memoryStorage({ [SESSION_KEY]: '{not json' })), null);
    assert.equal(loadSession(memoryStorage({ [SESSION_KEY]: JSON.stringify({ idToken: 'a' }) })), null);
    assert.equal(loadSession(null), null);
    clearSession(null); // no throw
  });
});
