// Repository static checks for the hr-demo-backend feature.
// Covers Requirements 22.3, 22.4, 22.10, 24.1, 24.5, 24.6, 26.1, 26.2.
// js/config.js may hold committed deploy values (public IDs) or all-empty values.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const CONFIG_KEYS = ['apiBaseUrl', 'region', 'userPoolId', 'clientId'];

function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
}

const gitAvailable = git(['rev-parse', '--is-inside-work-tree'])?.trim() === 'true';

/** Tracked files plus untracked, non-ignored files (this feature may not be committed yet). */
function repoFiles() {
  const tracked = git(['ls-files', '-z']) ?? '';
  const untracked = git(['ls-files', '-z', '--others', '--exclude-standard']) ?? '';
  const names = new Set([...tracked.split('\0'), ...untracked.split('\0')].filter(Boolean));
  return [...names]
    .filter((p) => !p.split('/').some((seg) => seg === '.git' || seg === 'node_modules'))
    .filter((p) => existsSync(join(root, p)) && statSync(join(root, p)).isFile())
    .sort();
}

/** Returns file text, or null for binary files (NUL byte in the first 8 KB). */
function readText(rel) {
  const buf = readFileSync(join(root, rel));
  if (buf.subarray(0, 8192).includes(0)) return null;
  return buf.toString('utf8');
}

function listFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, String(name)))
    .filter((path) => statSync(path).isFile());
}

// ---------------------------------------------------------------------------
// Requirement 26.1: no Cognito client secret, AWS access key, or session token

// Patterns are written so this file's own source does not match them.
const SECRET_PATTERNS = [
  { name: 'AWS access key ID', re: /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/ },
  { name: 'AWS secret access key assignment', re: /aws_secret_access_key\s*[=:]\s*['"]?[A-Za-z0-9/+=]{20,}/i },
  { name: 'AWS session token assignment', re: /aws_session_token\s*[=:]\s*['"]?[A-Za-z0-9/+=]{20,}/i },
  { name: 'SessionToken value', re: /["']?SessionToken["']?\s*[:=]\s*["'][A-Za-z0-9/+=]{20,}["']/ },
  { name: 'STS session token blob', re: /(?:FwoGZXIvYXdz|IQoJb3JpZ2lu)[A-Za-z0-9/+=]{50,}/ },
  // Cognito app client secrets are long alphanumeric strings; short test fixtures are allowed.
  { name: 'client secret value', re: /client_?secret["']?\s*[:=]\s*["']?[A-Za-z0-9+/=_-]{30,}/i },
];

test('no client secret, AWS access key, or session token in tracked or new files', { skip: !gitAvailable && 'git unavailable' }, () => {
  const files = repoFiles();
  assert.ok(files.length > 0, 'expected git to list repository files');
  assert.ok(files.includes('js/config.js'), 'js/config.js should be listed');

  const findings = [];
  for (const rel of files) {
    const text = readText(rel);
    if (text === null) continue;
    text.split('\n').forEach((line, i) => {
      for (const { name, re } of SECRET_PATTERNS) {
        if (re.test(line)) findings.push(`${rel}:${i + 1} contains ${name}`);
      }
    });
  }
  assert.deepEqual(findings, []);
});

test('frontend and backend source hold no non-empty client secret literal', () => {
  const files = [...listFiles(join(root, 'js')), ...listFiles(join(root, 'infra'))].filter((p) => /\.(m?js|sh|ya?ml|json)$/.test(p));
  const literal = /client_?secret["']?\s*[:=]\s*(["'])(?!\1)[^"'\n]+\1/i;
  const findings = [];
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (literal.test(line)) findings.push(`${relative(root, file)}:${i + 1}`);
    });
  }
  assert.deepEqual(findings, []);
});

test('the Cognito app client is created without a secret', () => {
  const cfn = readFileSync(join(root, 'infra/cfn.yaml'), 'utf8');
  assert.match(cfn, /^\s*GenerateSecret:\s*false\s*$/m);
  assert.doesNotMatch(cfn, /GenerateSecret:\s*true/);
});

// ---------------------------------------------------------------------------
// Requirements 22.3, 22.4, 26.1, 26.2: js/config.js exports exactly the four keys,
// with values either all empty or all in the deploy output formats.

const REGION_RE = /^[a-z]{2}(?:-gov)?-[a-z]+-\d$/;
const CONFIG_FORMATS = {
  apiBaseUrl: /^https:\/\/[a-z0-9]+\.execute-api\.([a-z]{2}(?:-gov)?-[a-z]+-\d)\.amazonaws\.com\/prod\/$/,
  region: REGION_RE,
  userPoolId: /^([a-z]{2}(?:-gov)?-[a-z]+-\d)_[A-Za-z0-9]+$/,
  clientId: /^[A-Za-z0-9]+$/,
};

/** Source-level checks: no secret text and no imports. Returns a list of problems. */
function configTextProblems(text) {
  const problems = [];
  if (/secret/i.test(text)) problems.push('must not mention a secret');
  if (/\bimport\b/.test(text)) problems.push('must not import anything');
  return problems;
}

/** Shape and value checks on the module's exports. Returns a list of problems. */
function configModuleProblems(mod) {
  const exportsList = Object.keys(mod);
  if (exportsList.length !== 1 || exportsList[0] !== 'APP_CONFIG') return [`must export only APP_CONFIG, got [${exportsList.join(', ')}]`];
  const cfg = mod.APP_CONFIG;
  if (cfg === null || typeof cfg !== 'object') return ['APP_CONFIG must be an object'];
  const keys = Object.keys(cfg).sort();
  if (JSON.stringify(keys) !== JSON.stringify([...CONFIG_KEYS].sort())) return [`APP_CONFIG keys must be ${CONFIG_KEYS.join(', ')}, got ${keys.join(', ')}`];
  const nonString = CONFIG_KEYS.filter((k) => typeof cfg[k] !== 'string');
  if (nonString.length) return nonString.map((k) => `APP_CONFIG.${k} must be a string`);

  const empty = CONFIG_KEYS.filter((k) => cfg[k] === '');
  if (empty.length === CONFIG_KEYS.length) return [];
  if (empty.length > 0) return [`APP_CONFIG values must be all empty or all filled; empty: ${empty.join(', ')}`];

  const problems = CONFIG_KEYS.filter((k) => !CONFIG_FORMATS[k].test(cfg[k])).map((k) => `APP_CONFIG.${k} has an unexpected format: ${cfg[k]}`);
  if (problems.length) return problems;
  const apiRegion = cfg.apiBaseUrl.match(CONFIG_FORMATS.apiBaseUrl)[1];
  const poolRegion = cfg.userPoolId.match(CONFIG_FORMATS.userPoolId)[1];
  if (apiRegion !== cfg.region) problems.push(`apiBaseUrl region ${apiRegion} does not match region ${cfg.region}`);
  if (poolRegion !== cfg.region) problems.push(`userPoolId region ${poolRegion} does not match region ${cfg.region}`);
  return problems;
}

function assertValidConfigSource(text, mod, label) {
  const problems = [...configTextProblems(text), ...configModuleProblems(mod)];
  assert.deepEqual(problems, [], `${label} problems`);
}

const FILLED = {
  apiBaseUrl: 'https://abc123defg.execute-api.ap-southeast-1.amazonaws.com/prod/',
  region: 'ap-southeast-1',
  userPoolId: 'ap-southeast-1_AbC123xyZ',
  clientId: '1a2b3c4d5e6f7g8h9i0jklmnop',
};
const EMPTY = { apiBaseUrl: '', region: '', userPoolId: '', clientId: '' };
const asModule = (cfg) => ({ APP_CONFIG: cfg });

test('config validator accepts all-empty and valid filled values', () => {
  assert.deepEqual(configModuleProblems(asModule(EMPTY)), []);
  assert.deepEqual(configModuleProblems(asModule(FILLED)), []);
  assert.deepEqual(configModuleProblems(asModule({ ...FILLED, apiBaseUrl: FILLED.apiBaseUrl.replaceAll('ap-southeast-1', 'us-east-1'), region: 'us-east-1', userPoolId: 'us-east-1_Xy9' })), []);
});

test('config validator rejects mixed empty and filled values', () => {
  for (const key of CONFIG_KEYS) {
    assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, [key]: '' })), [], `only ${key} empty`);
    assert.notDeepEqual(configModuleProblems(asModule({ ...EMPTY, [key]: FILLED[key] })), [], `only ${key} filled`);
  }
});

test('config validator rejects bad formats and region mismatches', () => {
  const bad = {
    apiBaseUrl: ['http://abc123defg.execute-api.ap-southeast-1.amazonaws.com/prod/', 'https://abc123defg.execute-api.ap-southeast-1.amazonaws.com/', 'https://abc123defg.execute-api.ap-southeast-1.amazonaws.com/prod', 'https://evil.example.com/prod/'],
    region: ['Singapore', 'ap-southeast', 'AP-SOUTHEAST-1'],
    userPoolId: ['AbC123xyZ', 'ap-southeast-1-AbC123', 'ap-southeast-1_'],
    clientId: ['abc-123', 'abc 123', 'abc_123'],
  };
  for (const [key, values] of Object.entries(bad)) {
    for (const value of values) assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, [key]: value })), [], `${key}=${value}`);
  }
  assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, region: 'us-east-1' })), [], 'region differs from apiBaseUrl and userPoolId');
  assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, userPoolId: 'us-east-1_AbC123xyZ' })), [], 'userPoolId region mismatch');
  assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, apiBaseUrl: FILLED.apiBaseUrl.replace('ap-southeast-1', 'us-east-1') })), [], 'apiBaseUrl region mismatch');
});

test('config validator rejects extra or missing keys, extra exports, and non-string values', () => {
  assert.notDeepEqual(configModuleProblems(asModule({ ...EMPTY, clientSecret: '' })), [], 'extra APP_CONFIG key');
  assert.notDeepEqual(configModuleProblems(asModule({ ...FILLED, extra: 'x' })), [], 'extra APP_CONFIG key with filled values');
  const { clientId, ...missing } = EMPTY;
  assert.notDeepEqual(configModuleProblems(asModule(missing)), [], 'missing key');
  assert.notDeepEqual(configModuleProblems({ APP_CONFIG: EMPTY, OTHER: 1 }), [], 'extra export');
  assert.notDeepEqual(configModuleProblems({}), [], 'no exports');
  assert.notDeepEqual(configModuleProblems(asModule({ ...EMPTY, region: null })), [], 'non-string value');
});

test('config text check rejects secret text and imports', () => {
  assert.deepEqual(configTextProblems("export const APP_CONFIG = { apiBaseUrl: '', region: '', userPoolId: '', clientId: '' };\n"), []);
  assert.notDeepEqual(configTextProblems("export const APP_CONFIG = {}; // clientSecret\n"), []);
  assert.notDeepEqual(configTextProblems("import x from './x.js';\nexport const APP_CONFIG = {};\n"), []);
});

test('working-copy js/config.js passes the config validator', async () => {
  const text = readFileSync(join(root, 'js/config.js'), 'utf8');
  const mod = await import('../js/config.js');
  assertValidConfigSource(text, mod, 'js/config.js');
});

test('committed js/config.js passes the config validator', async (t) => {
  if (!gitAvailable) return t.skip('git unavailable');
  const text = git(['show', 'HEAD:js/config.js']);
  if (text === null) return t.skip('js/config.js is not in HEAD');
  if (!/export\s+const\s+APP_CONFIG\b/.test(text)) return t.skip('committed config predates generated APP_CONFIG');
  const mod = await import('data:text/javascript,' + encodeURIComponent(text));
  assertValidConfigSource(text, mod, 'HEAD:js/config.js');
});

test('the deploy script writes only the four APP_CONFIG keys', () => {
  const script = readFileSync(join(root, 'infra/deploy-infra.sh'), 'utf8');
  const body = script.match(/^write_config\(\)\s*\{\n([\s\S]*?)^\}/m);
  assert.ok(body, 'deploy script should define write_config');
  assert.match(body[1], /export const APP_CONFIG = \{/);
  const written = [...body[1].matchAll(/(\w+): " \+ q\(/g)].map((m) => m[1]);
  assert.deepEqual(written, CONFIG_KEYS);
  assert.doesNotMatch(body[1], /secret/i);
});

// ---------------------------------------------------------------------------
// Requirement 22.10: the frontend sends only GET to the HR_API

test('js/api.js sends only GET requests', () => {
  const text = readFileSync(join(root, 'js/api.js'), 'utf8');
  const methods = [...text.matchAll(/\bmethod\s*:\s*([^,}\n]+)/g)].map((m) => m[1].trim());
  assert.ok(methods.length > 0, 'js/api.js should set a request method');
  assert.deepEqual([...new Set(methods)], ["'GET'"]);
});

test('the only non-GET request in js/ is the Cognito InitiateAuth POST in js/auth.js', () => {
  const findings = [];
  for (const file of listFiles(join(root, 'js')).filter((p) => p.endsWith('.js'))) {
    const rel = relative(root, file);
    const text = readFileSync(file, 'utf8');
    if (/XMLHttpRequest|sendBeacon|new\s+WebSocket|EventSource/.test(text)) findings.push(`${rel} uses a non-fetch transport`);
    for (const m of text.matchAll(/\bmethod\s*:\s*([^,}\n]+)/g)) {
      const value = m[1].trim();
      if (/^['"]GET['"]$/.test(value)) continue;
      if (rel === 'js/auth.js' && value === "'POST'") continue;
      findings.push(`${rel} uses method ${value}`);
    }
  }
  assert.deepEqual(findings, []);

  // The auth.js POST goes to the Cognito endpoint, never to the API base URL.
  const auth = readFileSync(join(root, 'js/auth.js'), 'utf8');
  const posts = [...auth.matchAll(/fetchFn\(([^,]+),\s*\{\s*method:\s*'POST'/g)].map((m) => m[1].trim());
  assert.deepEqual(posts, ['cognitoEndpoint(region)']);
  assert.match(auth, /cognito-idp\./);
  assert.doesNotMatch(auth, /apiBaseUrl/);
});

// ---------------------------------------------------------------------------
// Requirement 24.1: no new files at the repository root

const ROOT_FILES = ['.gitignore', 'README.md', 'amplify.yml', 'api-schema.json', 'index.html', 'package.json'];
const ROOT_DIRS = ['.git', '.kiro', 'css', 'infra', 'js', 'tests'];

function ignoredRootNames() {
  return readFileSync(join(root, '.gitignore'), 'utf8')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && !l.startsWith('!'))
    .map((l) => l.replace(/^\//, '').replace(/\/$/, ''))
    .filter((l) => !l.includes('/') && !l.includes('*'));
}

test('root entries match the pre-feature allowlist', () => {
  const ignored = new Set(ignoredRootNames());
  const entries = readdirSync(root, { withFileTypes: true }).filter((e) => !ignored.has(e.name));
  const files = entries.filter((e) => e.isFile()).map((e) => e.name).sort();
  const dirs = entries.filter((e) => e.isDirectory()).map((e) => e.name).sort();
  assert.deepEqual(files.filter((f) => !ROOT_FILES.includes(f)), [], 'unexpected root files');
  assert.deepEqual(dirs.filter((d) => !ROOT_DIRS.includes(d)), [], 'unexpected root directories');
});

// ---------------------------------------------------------------------------
// Requirements 24.5, 24.6: api-schema.json

const schema = JSON.parse(readFileSync(join(root, 'api-schema.json'), 'utf8'));

test('api-schema.json uses a placeholder server URL in ap-southeast-1', () => {
  assert.ok(Array.isArray(schema.servers) && schema.servers.length > 0, 'servers must be defined');
  for (const server of schema.servers) {
    assert.match(server.url, /^https:\/\/\{[a-z_]+\}\.execute-api\.ap-southeast-1\.amazonaws\.com\//);
    const variable = server.url.match(/\{([a-z_]+)\}/)[1];
    assert.ok(server.variables?.[variable], `server variable ${variable} must be declared`);
  }
  const text = JSON.stringify(schema);
  assert.doesNotMatch(text, /https:\/\/[a-z0-9]{10}\.execute-api\./, 'no real API ID in any URL');
});

test('api-schema.json defines PUT and DELETE on every entity detail path', () => {
  const detailPaths = Object.keys(schema.paths).filter((p) => /\/\{[a-z_]+\}$/.test(p));
  assert.equal(detailPaths.length, 6, `expected six detail paths, got ${detailPaths.join(', ')}`);
  for (const path of detailPaths) {
    const ops = schema.paths[path];
    assert.ok(ops.get, `${path} get`);
    assert.ok(ops.put, `${path} put`);
    assert.ok(ops.delete, `${path} delete`);
    assert.ok(ops.delete.responses?.['204'], `${path} delete must document 204`);
  }
});
