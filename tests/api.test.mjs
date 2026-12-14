import { test, describe, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { apiGet, ApiError, buildUrl, pathFor, resetApiConfig } from '../js/api.js';
import { TOKEN_TYPE_KEY } from '../js/settings.js';

const BASE = 'https://abc123.execute-api.us-west-2.amazonaws.com/prod/';
const FAR = Math.floor(Date.now() / 1000) + 3600;
const PAST = Math.floor(Date.now() / 1000) - 10;

const ID = 'ID-TOKEN-SECRET-VALUE';
const ACCESS = 'ACCESS-TOKEN-SECRET-VALUE';
const ID2 = 'ID-TOKEN-RENEWED';
const ACCESS2 = 'ACCESS-TOKEN-RENEWED';

function memStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function session(over = {}) {
  return {
    idToken: ID,
    accessToken: ACCESS,
    refreshToken: 'REFRESH-TOKEN-SECRET',
    idExp: FAR,
    accessExp: FAR,
    username: 'user-sub',
    displayName: 'user@example.com',
    ...over,
  };
}

const renewed = () => session({ idToken: ID2, accessToken: ACCESS2 });

function json(status, body) {
  return new Response(body === undefined ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** Builds deps whose fetchFn returns the queued responses in order and records each call. */
function makeDeps({ responses = [], sess = session(), storage = memStorage(), renew } = {}) {
  const calls = [];
  const renewCalls = [];
  let expired = 0;
  const deps = {
    fetchFn: async (url, init) => {
      calls.push({ url, init });
      const next = responses.shift();
      if (typeof next === 'function') return next();
      if (!next) throw new Error('unexpected fetch');
      return next;
    },
    getSettings: () => ({ apiBaseUrl: BASE, region: 'us-west-2', clientId: 'cid', clientSecret: 'sec' }),
    getSession: () => sess,
    renew: async (settings, s) => {
      renewCalls.push(s);
      return renew ? renew(settings, s) : renewed();
    },
    storage,
    onSessionExpired: () => {
      expired += 1;
    },
  };
  return {
    deps,
    calls,
    renewCalls,
    storage,
    get expired() {
      return expired;
    },
  };
}

const bearer = (call) => call.init.headers.Authorization;

function assertNoTokens(err) {
  for (const t of [ID, ACCESS, ID2, ACCESS2, 'REFRESH-TOKEN-SECRET']) {
    assert.ok(!String(err.message).includes(t), 'error message leaks a token');
    assert.ok(!String(err.bodyMessage ?? '').includes(t), 'bodyMessage leaks a token');
  }
}

afterEach(() => resetApiConfig());

describe('buildUrl', () => {
  test('without query keeps the /prod/ prefix', () => {
    assert.equal(buildUrl(BASE, 'employees'), BASE + 'employees');
  });

  test('leading slash on path does not drop /prod/', () => {
    assert.equal(buildUrl(BASE, '/employees'), BASE + 'employees');
    assert.equal(buildUrl(BASE, '//time-off/balance'), BASE + 'time-off/balance');
  });

  test('adds query params and skips undefined/null', () => {
    const url = new URL(buildUrl(BASE, 'employees', { limit: 20, next_token: 'a b&c', x: undefined, y: null }));
    assert.equal(url.pathname, '/prod/employees');
    assert.equal(url.searchParams.get('limit'), '20');
    assert.equal(url.searchParams.get('next_token'), 'a b&c');
    assert.equal(url.searchParams.has('x'), false);
    assert.equal(url.searchParams.has('y'), false);
  });

  test('empty query object adds no "?"', () => {
    assert.equal(buildUrl(BASE, 'tickets', {}), BASE + 'tickets');
  });
});

describe('pathFor', () => {
  test('fills and encodes "/" and spaces, strips leading slash', () => {
    assert.equal(pathFor('/employees/{employee_id}', { employee_id: 'a/b' }), 'employees/a%2Fb');
    assert.equal(pathFor('/tickets/{ticket_id}', { ticket_id: 'T 1' }), 'tickets/T%201');
  });

  test('throws on a missing parameter', () => {
    assert.throws(() => pathFor('/employees/{employee_id}', {}), /employee_id/);
    assert.throws(() => pathFor('/employees/{employee_id}', { employee_id: null }), /employee_id/);
  });
});

describe('apiGet', () => {
  test('200 with ID token: GET, only Authorization + Accept headers', async () => {
    const ctx = makeDeps({ responses: [json(200, { employees: [] })] });
    const out = await apiGet('employees', { limit: 5 }, ctx.deps);
    assert.deepEqual(out, { employees: [] });
    assert.equal(ctx.calls.length, 1);
    const { url, init } = ctx.calls[0];
    assert.equal(url, BASE + 'employees?limit=5');
    assert.equal(init.method, 'GET');
    assert.deepEqual(Object.keys(init.headers).sort(), ['Accept', 'Authorization']);
    assert.equal(init.headers.Authorization, 'Bearer ' + ID);
    assert.equal(init.headers.Accept, 'application/json');
    assert.equal(ctx.storage.getItem(TOKEN_TYPE_KEY), 'id');
  });

  test('401 then 200 with access token stores "access"', async () => {
    const ctx = makeDeps({ responses: [json(401, { message: 'Unauthorized' }), json(200, { ok: 1 })] });
    const out = await apiGet('employees', undefined, ctx.deps);
    assert.deepEqual(out, { ok: 1 });
    assert.equal(bearer(ctx.calls[0]), 'Bearer ' + ID);
    assert.equal(bearer(ctx.calls[1]), 'Bearer ' + ACCESS);
    assert.equal(ctx.storage.getItem(TOKEN_TYPE_KEY), 'access');
    assert.equal(ctx.renewCalls.length, 0);
    assert.equal(ctx.expired, 0);
  });

  test('stored "access" is tried first', async () => {
    const ctx = makeDeps({
      storage: memStorage({ [TOKEN_TYPE_KEY]: 'access' }),
      responses: [json(200, [])],
    });
    await apiGet('tickets', undefined, ctx.deps);
    assert.equal(ctx.calls.length, 1);
    assert.equal(bearer(ctx.calls[0]), 'Bearer ' + ACCESS);
    assert.equal(ctx.storage.getItem(TOKEN_TYPE_KEY), 'access');
  });

  test('both 401 -> renewal -> success with preferred type', async () => {
    const ctx = makeDeps({ responses: [json(401), json(401), json(200, { a: 1 })] });
    const out = await apiGet('emails', undefined, ctx.deps);
    assert.deepEqual(out, { a: 1 });
    assert.equal(ctx.renewCalls.length, 1);
    assert.equal(ctx.calls.length, 3);
    assert.equal(bearer(ctx.calls[2]), 'Bearer ' + ID2);
    assert.equal(ctx.storage.getItem(TOKEN_TYPE_KEY), 'id');
    assert.equal(ctx.expired, 0);
  });

  test('401 after renewal calls onSessionExpired and throws unauthorized', async () => {
    const ctx = makeDeps({ responses: [json(401), json(401), json(401)] });
    await assert.rejects(apiGet('emails', undefined, ctx.deps), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.kind, 'unauthorized');
      assertNoTokens(err);
      return true;
    });
    assert.equal(ctx.expired, 1);
  });

  test('expiring token triggers renewal before the first request', async () => {
    const ctx = makeDeps({ sess: session({ idExp: PAST }), responses: [json(200, {})] });
    await apiGet('employees', undefined, ctx.deps);
    assert.equal(ctx.renewCalls.length, 1);
    assert.equal(ctx.calls.length, 1);
    assert.equal(bearer(ctx.calls[0]), 'Bearer ' + ID2);
  });

  test('renewal failure calls onSessionExpired and throws unauthorized', async () => {
    const ctx = makeDeps({
      sess: session({ idExp: PAST }),
      renew: async () => {
        throw new Error('NotAuthorizedException ' + ID);
      },
    });
    await assert.rejects(apiGet('employees', undefined, ctx.deps), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.kind, 'unauthorized');
      assertNoTokens(err);
      return true;
    });
    assert.equal(ctx.expired, 1);
    assert.equal(ctx.calls.length, 0);
  });

  test('fetch rejection -> network, no status', async () => {
    const ctx = makeDeps({
      responses: [
        () => {
          throw new TypeError('Failed to fetch');
        },
      ],
    });
    await assert.rejects(apiGet('employees', undefined, ctx.deps), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.kind, 'network');
      assert.equal(err.status, undefined);
      assert.equal(err.path, 'employees');
      assertNoTokens(err);
      return true;
    });
  });

  const errorCases = [
    { status: 403, kind: 'forbidden', body: { message: 'User is not authorized' }, expect: 'User is not authorized' },
    { status: 404, kind: 'not_found', body: { Message: 'Not Found here' }, expect: 'Not Found here' },
    { status: 500, kind: 'server', body: { error: 'Internal boom' }, expect: 'Internal boom' },
    { status: 502, kind: 'server', body: { error: { message: 'nested msg' } }, expect: 'nested msg' },
    { status: 400, kind: 'http', body: { foo: 1 }, expect: undefined },
  ];
  for (const c of errorCases) {
    test(`${c.status} -> ${c.kind} with bodyMessage`, async () => {
      const ctx = makeDeps({ responses: [json(c.status, c.body)] });
      await assert.rejects(apiGet('/time-off', undefined, ctx.deps), (err) => {
        assert.ok(err instanceof ApiError);
        assert.equal(err.kind, c.kind);
        assert.equal(err.status, c.status);
        assert.equal(err.path, 'time-off');
        assert.equal(err.bodyMessage, c.expect);
        assertNoTokens(err);
        return true;
      });
      assert.equal(ctx.expired, 0);
    });
  }

  test('non-JSON 200 -> parse with bodyMessage <= 200 chars', async () => {
    const html = '<html>' + 'x'.repeat(500) + '</html>';
    const ctx = makeDeps({ responses: [new Response(html, { status: 200 })] });
    await assert.rejects(apiGet('employees', undefined, ctx.deps), (err) => {
      assert.equal(err.kind, 'parse');
      assert.ok(err.bodyMessage.length <= 200);
      assert.equal(err.bodyMessage, html.slice(0, 200));
      return true;
    });
  });

  test('empty 200 body -> null', async () => {
    const ctx = makeDeps({ responses: [new Response('', { status: 200 })] });
    assert.equal(await apiGet('employees', undefined, ctx.deps), null);
  });

  test('missing session -> unauthorized, onSessionExpired called', async () => {
    const ctx = makeDeps({ sess: null });
    await assert.rejects(apiGet('employees', undefined, ctx.deps), { kind: 'unauthorized' });
    assert.equal(ctx.expired, 1);
    assert.equal(ctx.calls.length, 0);
  });

  test('error messages never contain token strings (body echoes token)', async () => {
    // Even if the server echoes a header back, the message only comes from known JSON fields.
    const ctx = makeDeps({ responses: [json(500, { detail: 'Bearer ' + ID })] });
    await assert.rejects(apiGet('employees', undefined, ctx.deps), (err) => {
      assertNoTokens(err);
      return true;
    });
  });
});
