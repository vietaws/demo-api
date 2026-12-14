// Route consistency between infra/cfn.yaml and the Entity_Registry (Requirement 25.6).
// Rebuilds every AWS::ApiGateway::Method's full path from the template and compares the
// non-OPTIONS routes with the routes the registry implies, then checks that each entity's
// handler actually routes every template route on its path (no 404 "Resource not found",
// no 405). Runs against Fake_DB; no network, no AWS SDK.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadTemplate, apiMethods } from './helpers/cfn-yaml.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import { ENTITIES } from '../infra/lambda/entities.mjs';

const EXTRA_ROUTES = ['GET /time-off/balance', 'PATCH /tickets/{ticket_id}/comments'];

/** Routes implied by the Entity_Registry, as "METHOD /path" strings. */
function registryRoutes() {
  const routes = [];
  for (const { basePath, idField } of ENTITIES) {
    const item = `${basePath}/{${idField}}`;
    routes.push(`GET ${basePath}`, `POST ${basePath}`, `GET ${item}`, `PUT ${item}`, `DELETE ${item}`);
  }
  return [...routes, ...EXTRA_ROUTES];
}

/** Non-OPTIONS template routes as { route, method, path }. */
function templateRoutes() {
  return apiMethods(loadTemplate())
    .filter((m) => m.httpMethod !== 'OPTIONS')
    .map((m) => ({ route: `${m.httpMethod} ${m.path}`, method: m.httpMethod, path: m.path }));
}

/** Set equality with a readable missing/extra diff on failure. */
function assertSameRoutes(actual, expected) {
  const a = new Set(actual);
  const e = new Set(expected);
  const missing = [...e].filter((r) => !a.has(r)).sort();
  const extra = [...a].filter((r) => !e.has(r)).sort();
  const lines = [];
  if (missing.length) lines.push(`missing from template:\n  ${missing.join('\n  ')}`);
  if (extra.length) lines.push(`not in Entity_Registry:\n  ${extra.join('\n  ')}`);
  assert.ok(lines.length === 0, `template routes differ from the registry\n${lines.join('\n')}`);
}

/** Entity owning a path: the registry entry with the longest basePath prefix. */
function entityFor(path) {
  return ENTITIES
    .filter((e) => path === e.basePath || path.startsWith(`${e.basePath}/`))
    .sort((x, y) => y.basePath.length - x.basePath.length)[0];
}

test('template defines exactly the registry routes plus the two extra routes (25.6)', () => {
  const routes = templateRoutes().map((r) => r.route);
  assert.equal(new Set(routes).size, routes.length, 'template declares a route twice');
  assertSameRoutes(routes, registryRoutes());
});

test('each entity handler routes every template route on its path (25.6)', async () => {
  const modules = new Map();
  for (const { key } of ENTITIES) {
    modules.set(key, await import(`../infra/lambda/${key}.mjs`));
  }

  for (const { route, method, path } of templateRoutes()) {
    const entity = entityFor(path);
    assert.ok(entity, `${route}: no Entity_Registry entry owns this path`);
    const { createHandler } = modules.get(entity.key);
    const handler = createHandler(createFakeDb({ idField: entity.idField }));

    const pathParameters = {};
    for (const [, name] of path.matchAll(/\{([^}]+)\}/g)) pathParameters[name] = 'MISSING-1';
    const res = await handler({ httpMethod: method, resource: path, pathParameters });

    assert.notEqual(res.statusCode, 405, `${route}: handler answered 405 (${res.body})`);
    const message = res.body ? JSON.parse(res.body).message : undefined;
    assert.notEqual(message, 'Resource not found', `${route}: handler does not route this path`);
  }
});
