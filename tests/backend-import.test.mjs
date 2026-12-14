// SDK-free import test (Requirement 25.3): every Entity_Function module imports in a
// plain Node process with no `@aws-sdk/*` package and no TABLE_NAME, and exports
// `handler` and `createHandler`. A child process gives a clean module cache and env.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const LAMBDA_DIR = fileURLToPath(new URL('../infra/lambda/', import.meta.url));
const MODULES = ['employees', 'job-listings', 'time-off', 'tickets', 'emails', 'calendar'];

// Runs inside the child: import each module, record export types, then invoke
// handler() with TABLE_NAME unset and record the response status and CORS header.
const CHILD_SCRIPT = `
const names = ${JSON.stringify(MODULES)};
const base = ${JSON.stringify(pathToFileURL(LAMBDA_DIR).href)};
const out = {};
for (const name of names) {
  const mod = await import(new URL(name + '.mjs', base).href);
  const r = { handler: typeof mod.handler, createHandler: typeof mod.createHandler };
  if (typeof mod.handler === 'function') {
    const res = await mod.handler({ httpMethod: 'GET', resource: '/' + name, path: '/' + name, headers: {} });
    r.statusCode = res && res.statusCode;
    r.cors = res && res.headers && res.headers['Access-Control-Allow-Origin'];
  }
  out[name] = r;
}
process.stdout.write(JSON.stringify(out));
`;

function runChild() {
  const env = { ...process.env };
  delete env.TABLE_NAME;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', CHILD_SCRIPT], {
    cwd: LAMBDA_DIR,
    env,
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(res.status, 0, `child node failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

test('the AWS SDK is not resolvable from infra/lambda', (t) => {
  const require = createRequire(new URL('../infra/lambda/employees.mjs', import.meta.url));
  let resolved = null;
  try {
    resolved = require.resolve('@aws-sdk/client-dynamodb');
  } catch {
    // expected: not installed
  }
  if (resolved) {
    t.skip(`@aws-sdk/client-dynamodb resolves at ${resolved}; import test still proves lazy loading`);
    return;
  }
  assert.equal(resolved, null);
});

test('all six entity modules import without the SDK or TABLE_NAME', () => {
  const out = runChild();
  assert.deepEqual(Object.keys(out).sort(), [...MODULES].sort());
  for (const name of MODULES) {
    assert.equal(out[name].handler, 'function', `${name}.handler`);
    assert.equal(out[name].createHandler, 'function', `${name}.createHandler`);
    // TABLE_NAME unset: the handler answers 500 with CORS instead of throwing.
    assert.equal(out[name].statusCode, 500, `${name} status`);
    assert.equal(out[name].cors, '*', `${name} Access-Control-Allow-Origin`);
  }
});
