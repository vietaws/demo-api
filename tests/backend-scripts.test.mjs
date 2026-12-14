// Static and light behavioural checks of the deploy and reset scripts.
// Nothing here calls AWS: the behavioural tests only source
// infra/lib/aws-helpers.sh and call functions that need no AWS CLI.
//
// Layout (extend by adding sections at the end):
//   helpers        file reading, comment stripping, function extraction, bash runner
//   9.5            pre-checks, menu, naming rules, Deploy action, password tracing
//   11.6           seeding and Delete all (the Delete test runs the script
//                  against a stub `aws` on PATH and cancels before any change)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Helpers

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const DEPLOY = 'infra/deploy-infra.sh';
const RESET = 'infra/reset-data.sh';
const AWS_HELPERS = 'infra/lib/aws-helpers.sh';
const SEED_LIB = 'infra/lib/seed-lib.sh';
const ENTRY_SCRIPTS = [DEPLOY, RESET];
const LIB_SCRIPTS = [AWS_HELPERS, SEED_LIB];
const ALL_SCRIPTS = [...ENTRY_SCRIPTS, ...LIB_SCRIPTS];

const cache = new Map();
function src(rel) {
  if (!cache.has(rel)) cache.set(rel, readFileSync(join(ROOT, rel), 'utf8'));
  return cache.get(rel);
}

// Removes a shell comment from one line: a `#` at the start or after
// whitespace, outside quotes. `${#var}` and `'#k'` are kept.
function stripComment(line) {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === '\\' && quote === '"') i++;
      else if (c === quote) quote = '';
    } else if (c === '\\') {
      i++;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

// Code lines of a script with their 1-based line numbers: full-line and
// trailing comments removed, blank lines dropped. Heredoc bodies are kept
// (they are data the script prints or sends).
function codeLines(rel) {
  return src(rel)
    .split('\n')
    .map((text, i) => ({ n: i + 1, text: stripComment(text).trimEnd() }))
    .filter((l) => l.text.trim() !== '');
}

// Top-level function definitions of a script: name, first and last line
// (1-based, inclusive). A body ends at the first line that is exactly `}`.
function functions(rel) {
  const lines = src(rel).split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\(\)\s*\{\s*$/.exec(lines[i]);
    if (!m) continue;
    let end = i + 1;
    while (end < lines.length && lines[end] !== '}') end++;
    out.push({ name: m[1], start: i + 1, end: end + 1 });
  }
  return out;
}

function functionBody(rel, name) {
  const fn = functions(rel).find((f) => f.name === name);
  assert.ok(fn, `${rel} defines ${name}()`);
  return codeLines(rel).filter((l) => l.n > fn.start && l.n < fn.end);
}

// Index of the first line in `lines` that matches `re`, or -1.
function indexOf(lines, re) {
  return lines.findIndex((l) => re.test(l.text));
}

const bash = spawnSync('bash', ['--version'], { encoding: 'utf8' });
const HAS_BASH = bash.status === 0;
const NO_BASH = HAS_BASH ? false : 'bash is not available';

// Runs a bash snippet from the repo root with a minimal environment.
function runBash(script, env = {}) {
  return spawnSync('bash', ['-c', script], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', ...env },
  });
}

// ---------------------------------------------------------------------------
// 9.5 Shell basics (Requirements 16.1, 16.7)

test('entry scripts enable set -euo pipefail before any other command', () => {
  for (const rel of ENTRY_SCRIPTS) {
    const lines = codeLines(rel);
    assert.equal(src(rel).split('\n')[0], '#!/usr/bin/env bash', `${rel} shebang`);
    assert.equal(lines[0].text, 'set -euo pipefail', `${rel}: first command is set -euo pipefail`);
  }
});

test('library scripts do not change shell options (they are sourced)', () => {
  for (const rel of LIB_SCRIPTS) {
    for (const l of codeLines(rel)) {
      assert.doesNotMatch(l.text, /^\s*set\s+[-+][euo]/, `${rel}:${l.n} sets shell options`);
    }
  }
});

test('entry scripts are executable', () => {
  for (const rel of ENTRY_SCRIPTS) {
    const mode = statSync(join(ROOT, rel)).mode;
    assert.ok((mode & 0o111) !== 0, `${rel} has an execute bit (mode ${(mode & 0o777).toString(8)})`);
  }
});

test('no script uses jq', () => {
  for (const rel of ALL_SCRIPTS) {
    for (const l of codeLines(rel)) {
      assert.doesNotMatch(l.text, /\bjq\b/, `${rel}:${l.n} uses jq`);
    }
  }
});

test('AWS CLI output is read with --query and --output text', () => {
  const lines = codeLines(AWS_HELPERS);
  const describe = indexOf(lines, /aws cloudformation describe-stacks/);
  assert.ok(describe >= 0, 'stack_output calls describe-stacks');
  const call = lines.slice(describe, describe + 4).map((l) => l.text).join('\n');
  assert.match(call, /--query /);
  assert.match(call, /--output text/);
  assert.match(src(AWS_HELPERS), /aws sts get-caller-identity --query Account --output text/);
});

test('bash -n accepts every script', { skip: NO_BASH }, () => {
  for (const rel of ALL_SCRIPTS) {
    const r = spawnSync('bash', ['-n', rel], { cwd: ROOT, encoding: 'utf8' });
    assert.equal(r.status, 0, `bash -n ${rel}: ${r.stderr}`);
  }
});

// ---------------------------------------------------------------------------
// 9.5 Quoting (Requirement 16.8)

// Finds `$name` / `${...}` expansions outside double quotes, skipping
// single-quoted text (it may span lines), heredoc bodies, and `$((...))`.
// `$(...)` starts a new quoting context, so `"$(cmd "${x}")"` is quoted.
function unquotedExpansions(rel) {
  const found = [];
  const lines = src(rel).split('\n');
  let single = false;
  let heredoc = null;
  for (let n = 0; n < lines.length; n++) {
    const raw = lines[n];
    if (heredoc) {
      if (raw.trim() === heredoc) heredoc = null;
      continue;
    }
    const line = single ? raw : stripComment(raw);
    const stack = [{ dbl: false, depth: 0 }];
    let arith = 0;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      const ctx = stack.at(-1);
      if (single) {
        if (c === "'") single = false;
        continue;
      }
      if (c === '\\') { i++; continue; }
      if (line.startsWith('$((', i)) { arith++; i += 2; continue; }
      if (arith && line.startsWith('))', i)) { arith--; i++; continue; }
      if (line.startsWith('$(', i)) { stack.push({ dbl: false, depth: 0 }); i++; continue; }
      if (c === '"') { ctx.dbl = !ctx.dbl; continue; }
      if (ctx.dbl) {
        continue;
      }
      if (c === "'") { single = true; continue; }
      if (stack.length > 1 && c === '(') { ctx.depth++; continue; }
      if (stack.length > 1 && c === ')') {
        if (ctx.depth > 0) ctx.depth--;
        else stack.pop();
        continue;
      }
      if (c === '$' && !arith && /[A-Za-z_{]/.test(line[i + 1] ?? '')) {
        found.push(`${rel}:${n + 1}: ${raw.trim()}`);
      }
    }
    const h = /<<-?\s*'?([A-Za-z_]+)'?/.exec(line);
    if (h && !single) heredoc = h[1];
  }
  return found;
}

test('every interpolated variable is quoted', () => {
  for (const rel of ALL_SCRIPTS) {
    assert.deepEqual(unquotedExpansions(rel), [], `${rel} has unquoted expansions`);
  }
});

// ---------------------------------------------------------------------------
// 9.5 Stack name and region (Requirements 1.1, 1.3, 1.4)

test('aws-helpers defines the defaults and the required prefix', () => {
  const s = src(AWS_HELPERS);
  assert.match(s, /^REQUIRED_STACK_PREFIX="vietvn-demo-"$/m);
  const body = functionBody(AWS_HELPERS, 'resolve_names').map((l) => l.text.trim());
  assert.ok(body.includes('STACK_NAME="${STACK_NAME:-vietvn-demo-hr-api}"'), 'STACK_NAME default');
  assert.ok(body.includes('AWS_REGION="${AWS_REGION:-ap-southeast-1}"'), 'AWS_REGION default');
  const prefix = functionBody(AWS_HELPERS, 'require_prefix').map((l) => l.text).join('\n');
  assert.match(prefix, /"\$\{REQUIRED_STACK_PREFIX\}"\*\)/, 'require_prefix matches the prefix');
  assert.match(prefix, /exit 1/, 'require_prefix exits non-zero');
});

test('deploy main() resolves and checks the stack name before any AWS call', () => {
  const body = functionBody(DEPLOY, 'main');
  const order = ['resolve_names', 'require_prefix', 'check_tools', 'check_identity', 'choose_action', 'deploy_all'];
  const idx = order.map((name) => indexOf(body, new RegExp(`\\b${name}\\b`)));
  idx.forEach((v, i) => assert.ok(v >= 0, `main() calls ${order[i]}`));
  for (let i = 1; i < idx.length; i++) {
    assert.ok(idx[i - 1] < idx[i], `${order[i - 1]} runs before ${order[i]}`);
  }
  assert.equal(indexOf(body, /\baws\b/), -1, 'main() itself calls no AWS CLI');
});

test('reset script checks the stack name before its first AWS call', () => {
  const lines = codeLines(RESET);
  const resolve = indexOf(lines, /^resolve_names$/);
  const prefix = indexOf(lines, /^require_prefix$/);
  const firstAws = indexOf(lines, /\baws\s/);
  assert.ok(resolve >= 0 && prefix > resolve, 'resolve_names then require_prefix');
  assert.ok(firstAws > prefix, 'first aws command comes after require_prefix');
});

test('both entry scripts source aws-helpers.sh', () => {
  for (const rel of ENTRY_SCRIPTS) {
    assert.match(src(rel), /^\. "\$\{SCRIPT_DIR\}\/lib\/aws-helpers\.sh"$/m, rel);
  }
});

test('resolve_names applies defaults and overrides', { skip: NO_BASH }, () => {
  const print = `. ${AWS_HELPERS}; resolve_names; printf '%s %s' "$STACK_NAME" "$AWS_REGION"`;
  const def = runBash(print);
  assert.equal(def.status, 0, def.stderr);
  assert.equal(def.stdout, 'vietvn-demo-hr-api ap-southeast-1');
  const over = runBash(print, { STACK_NAME: 'vietvn-demo-x', AWS_REGION: 'us-west-2' });
  assert.equal(over.stdout, 'vietvn-demo-x us-west-2');
});

test('require_prefix rejects names without vietvn-demo- and accepts names with it', { skip: NO_BASH }, () => {
  for (const name of ['foo', 'vietvn-demo', 'demo-vietvn-demo-x', '']) {
    const r = runBash(`set -euo pipefail; . ${AWS_HELPERS}; require_prefix; echo reached`, { STACK_NAME: name });
    assert.notEqual(r.status, 0, `rejects '${name}'`);
    assert.match(r.stderr, /vietvn-demo-/, 'error names the prefix');
    assert.doesNotMatch(r.stdout, /reached/);
  }
  const ok = runBash(`set -euo pipefail; . ${AWS_HELPERS}; STACK_NAME=vietvn-demo-hr-api; require_prefix; echo reached`);
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(ok.stdout.trim(), 'reached');
});

test('reset script stops on a bad prefix before checking tools', { skip: NO_BASH }, () => {
  // PATH without aws would fail check_tools; a prefix error must come first.
  const r = runBash(`bash ${RESET} --yes`, { STACK_NAME: 'other-stack' });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /must start with the prefix 'vietvn-demo-'/);
});

// ---------------------------------------------------------------------------
// 9.5 Menu (Requirement 16.5)

test('deploy menu has the exact option text and is printed by choose_action', () => {
  const s = src(DEPLOY);
  assert.match(s, /^MENU_DEPLOY="1\) Deploy \(create or update\)"$/m);
  assert.match(s, /^MENU_DELETE="2\) Delete all stack"$/m);
  const body = functionBody(DEPLOY, 'choose_action').map((l) => l.text).join('\n');
  assert.match(body, /printf '\\n%s\\n%s\\n' "\$\{MENU_DEPLOY\}" "\$\{MENU_DELETE\}"/);
  assert.match(body, /1\|deploy\)/);
  assert.match(body, /2\|delete\)/);
  assert.match(body, /return 1/, 'invalid choice returns non-zero');
});

// ---------------------------------------------------------------------------
// 9.5 Deploy action (Requirements 17.3, 17.4)

function joined(rel, name) {
  return functionBody(rel, name).map((l) => l.text).join('\n');
}

test('deploy uses CAPABILITY_IAM and --no-fail-on-empty-changeset', () => {
  const body = joined(DEPLOY, 'deploy_all');
  const deploy = body.slice(body.indexOf('aws cloudformation deploy'));
  assert.ok(body.includes('aws cloudformation deploy'), 'deploy_all runs cloudformation deploy');
  assert.match(deploy, /--capabilities CAPABILITY_IAM/);
  assert.match(deploy, /--no-fail-on-empty-changeset/);
  assert.ok(body.indexOf('aws cloudformation package') < body.indexOf('aws cloudformation deploy'), 'package runs first');
});

test('deploy creates an API deployment for the prod stage after the stack deploy', () => {
  assert.match(src(DEPLOY), /^API_STAGE="prod"$/m);
  const body = joined(DEPLOY, 'deploy_all');
  const create = body.indexOf('aws apigateway create-deployment');
  assert.ok(create > body.indexOf('aws cloudformation deploy'), 'create-deployment after deploy');
  assert.match(body.slice(create), /--stage-name "\$\{API_STAGE\}"/);
});

test('default user password is set as permanent', () => {
  const body = joined(DEPLOY, 'ensure_user');
  const set = body.slice(body.indexOf('admin-set-user-password'));
  assert.ok(body.includes('admin-set-user-password'));
  assert.match(set, /--password "\$\{DEFAULT_PASSWORD\}"/);
  assert.match(set, /--permanent/);
});

// ---------------------------------------------------------------------------
// 9.5 Password tracing (Requirement 26.4)

// Every code line that touches the password must follow a `set +x` in the
// same block (function body or top level) with no `set -x` in between.
// The restore `if ...; then set -x; fi` must come after the last such line.
const PASSWORD = /DEFAULT_PASSWORD|--password\b/;

function blockOf(fns, n) {
  return fns.find((f) => n > f.start && n < f.end) ?? null;
}

test('tracing is off on every line that handles the password', () => {
  const fns = functions(DEPLOY);
  const lines = codeLines(DEPLOY);
  const uses = lines.filter((l) => PASSWORD.test(l.text));
  assert.ok(uses.length >= 3, 'password is assigned, passed to the CLI, and printed');
  for (const use of uses) {
    const block = blockOf(fns, use.n);
    const scope = lines.filter((l) => l.n < use.n && blockOf(fns, l.n) === block);
    let off = false;
    for (const l of scope) {
      if (/\bset \+x\b/.test(l.text)) off = true;
      else if (/\bset -x\b/.test(l.text)) off = false;
    }
    assert.ok(off, `${DEPLOY}:${use.n} handles the password with tracing on (${block ? block.name + '()' : 'top level'})`);
  }
});

test('the password is used only where tracing is managed', () => {
  const fns = functions(DEPLOY);
  const users = new Set(
    codeLines(DEPLOY)
      .filter((l) => PASSWORD.test(l.text))
      .map((l) => blockOf(fns, l.n)?.name ?? '<top>'),
  );
  assert.deepEqual([...users].sort(), ['<top>', 'ensure_user', 'print_summary']);
  for (const name of ['ensure_user', 'print_summary']) {
    const body = functionBody(DEPLOY, name).map((l) => l.text);
    assert.match(body[1], /case "\$-" in \*x\*\) xtrace_on=1 ;; esac/, `${name} saves the tracing state`);
    assert.match(body[2], /\{ set \+x; \} 2>\/dev\/null/, `${name} turns tracing off`);
    assert.match(body.at(-1), /if \[ "\$\{xtrace_on\}" -eq 1 \]; then set -x; fi/, `${name} restores tracing last`);
  }
});

test('bash -x does not print the password before the summary', { skip: NO_BASH }, () => {
  // Trace the top-level assignment block on its own (no AWS calls).
  const s = src(DEPLOY);
  const start = s.indexOf('DEFAULT_USERNAME=');
  const end = s.indexOf('unset _xtrace_on');
  assert.ok(start > 0 && end > start);
  const password = /^DEFAULT_PASSWORD="([^"]+)"$/m.exec(s)?.[1];
  assert.ok(password, 'DEFAULT_PASSWORD is assigned a literal');
  const r = runBash(`set -x\n${s.slice(start, end)}\nset +x\necho "len=\${#DEFAULT_PASSWORD}"`);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!r.stderr.includes(password), 'trace output contains the password');
  assert.equal(r.stdout.trim(), `len=${password.length}`, 'the password is still assigned');
});

// ---------------------------------------------------------------------------
// 11.6 Seeding (Requirements 17.7, 19.10)

test('deploy script sources seed-lib.sh and reuses its seeding functions', () => {
  assert.match(src(DEPLOY), /^\. "\$\{SCRIPT_DIR\}\/lib\/seed-lib\.sh"$/m, 'deploy sources seed-lib.sh');
  assert.match(src(RESET), /^\. "\$\{SCRIPT_DIR\}\/lib\/seed-lib\.sh"$/m, 'reset sources seed-lib.sh');
  const lib = functions(SEED_LIB).map((f) => f.name);
  const own = functions(DEPLOY).map((f) => f.name);
  for (const name of lib) assert.ok(!own.includes(name), `deploy does not redefine ${name}()`);
  const deployCode = codeLines(DEPLOY).map((l) => l.text).join('\n');
  assert.doesNotMatch(deployCode, /batch-write-item/, 'deploy has no batch-write logic of its own');
  const body = joined(DEPLOY, 'seed_if_empty');
  for (const name of ['entity_specs', 'table_is_empty', 'load_seed']) {
    assert.match(body, new RegExp(`\\b${name}\\b`), `seed_if_empty calls ${name}`);
  }
  assert.doesNotMatch(body, /\bclear_table\b/, 'first-deploy seeding never clears data');
});

test('seed_if_empty keeps existing data and stops on a table read error', () => {
  const body = joined(DEPLOY, 'seed_if_empty');
  assert.match(body, /table_is_empty "\$\{tables\[\$i\]\}" \|\| status=\$\?/, 'status of table_is_empty is captured');
  assert.match(body, /1\) non_empty=/, 'status 1 marks a table with items');
  assert.match(body, /\*\)\s*\n\s*_err [^\n]*cannot read table[^\n]*\n\s*exit 1/, 'other statuses stop the deploy');
  const kept = body.indexOf('Existing data kept');
  const load = body.indexOf('load_seed');
  assert.ok(kept > 0 && load > kept, 'the kept-data branch comes before loading');
  assert.match(body.slice(kept, load), /return 0/, 'kept-data branch returns without loading');
});

test('deploy_all seeds after writing js/config.js and before the summary', () => {
  const body = functionBody(DEPLOY, 'deploy_all');
  const write = indexOf(body, /\bwrite_config\b/);
  const seed = indexOf(body, /^\s*seed_if_empty$/);
  const summary = indexOf(body, /^\s*print_summary$/);
  assert.ok(write >= 0 && seed > write, 'seed_if_empty after write_config');
  assert.ok(summary > seed, 'print_summary after seed_if_empty');
});

// ---------------------------------------------------------------------------
// 11.6 Delete all (Requirements 18.1, 18.3, 18.4, 18.5)

test('confirm_delete asks for the typed stack name and supports CONFIRM_STACK_NAME', () => {
  const body = joined(DEPLOY, 'confirm_delete');
  assert.match(body, /\[ -t 0 \]/, 'checks for a terminal');
  assert.match(body, /read -r -p "Type the stack name \(\$\{STACK_NAME\}\) to confirm: " typed/);
  assert.match(body, /typed="\$\{CONFIRM_STACK_NAME\}"/, 'non-interactive runs use CONFIRM_STACK_NAME');
  assert.match(body.trim().split('\n').at(-1), /^\s*\[ "\$\{typed\}" = "\$\{STACK_NAME\}" \]$/, 'exact match decides');
});

test('delete_all confirms before any change and resets js/config.js last', () => {
  const body = functionBody(DEPLOY, 'delete_all');
  const confirm = indexOf(body, /if ! confirm_delete; then/);
  assert.ok(confirm >= 0, 'delete_all calls confirm_delete');
  assert.match(body[confirm + 1].text, /Deletion cancelled/);
  assert.match(body[confirm + 2].text, /^\s*exit 1$/);
  assert.equal(indexOf(body, /\baws\b/), -1, 'delete_all itself calls no AWS CLI');
  const order = ['delete_stack', 'delete_bucket', 'write_config "" "" "" ""', 'Delete complete.'];
  const idx = order.map((s) => body.findIndex((l) => l.text.includes(s)));
  idx.forEach((v, i) => assert.ok(v > confirm, `${order[i]} comes after the confirmation`));
  for (let i = 1; i < idx.length; i++) assert.ok(idx[i - 1] < idx[i], `${order[i - 1]} before ${order[i]}`);
  assert.match(body[idx[2]].text, /run_step "Reset js\/config\.js" write_config "" "" "" ""$/);
});

test('delete_stack deletes the stack, waits, and skips a missing stack', () => {
  const body = joined(DEPLOY, 'delete_stack');
  const describe = body.indexOf('aws cloudformation describe-stacks');
  const del = body.indexOf('aws cloudformation delete-stack --stack-name "${STACK_NAME}"');
  const wait = body.indexOf('aws cloudformation wait stack-delete-complete --stack-name "${STACK_NAME}"');
  assert.ok(describe >= 0 && del > describe && wait > del, 'describe-stacks, delete-stack, then wait');
  assert.match(body.slice(describe, del), /\*"does not exist"\*\)\s*\n[^\n]*not found, skipping/);
});

test('delete_bucket empties every version and delete marker, then deletes the bucket', () => {
  const empty = joined(DEPLOY, 'empty_bucket');
  const list = empty.slice(empty.indexOf('aws s3api list-object-versions'));
  assert.ok(empty.includes('aws s3api list-object-versions'), 'lists object versions');
  assert.match(list, /--query '[^']*Versions\[\][^']*DeleteMarkers\[\][^']*'/, 'listing includes versions and delete markers');
  assert.match(empty, /aws s3api delete-objects[\s\S]*--delete "file:\/\/\$\{batch\}"/, 'deletes listed versions');
  assert.match(empty, /slice\(i \* 1000, \(i \+ 1\) \* 1000\)/, 'batches of at most 1000 keys');
  const del = joined(DEPLOY, 'delete_bucket');
  const head = del.indexOf('aws s3api head-bucket');
  const call = del.search(/^\s*empty_bucket$/m);
  const remove = del.indexOf('aws s3api delete-bucket');
  assert.ok(head >= 0 && call > head && remove > call, 'head-bucket, empty_bucket, then delete-bucket');
});

// Runs `deploy-infra.sh delete` non-interactively against a stub `aws` that
// records its calls. The stub answers only --version and sts; anything else
// fails, so no path can reach AWS. js/config.js is backed up and restored.
test('Delete with a wrong CONFIRM_STACK_NAME cancels before any change', { skip: NO_BASH }, () => {
  const configPath = join(ROOT, 'js/config.js');
  const before = readFileSync(configPath);
  const dir = mkdtempSync(join(tmpdir(), 'deploy-stub-'));
  try {
    const log = join(dir, 'calls.log');
    writeFileSync(log, '');
    const stub = join(dir, 'aws');
    writeFileSync(
      stub,
      [
        '#!/usr/bin/env bash',
        'printf \'%s\\n\' "$*" >> "${AWS_STUB_LOG}"',
        'case "$1" in',
        '  --version) echo "aws-cli/2.15.30 Python/3.11.8 Darwin/23.0.0 source/arm64"; exit 0 ;;',
        '  sts) echo "123456789012"; exit 0 ;;',
        'esac',
        'echo "stub aws: unexpected call: $*" >&2',
        'exit 99',
        '',
      ].join('\n'),
    );
    chmodSync(stub, 0o755);
    const r = runBash(`bash ${DEPLOY} delete </dev/null`, {
      PATH: `${dir}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      AWS_STUB_LOG: log,
      CONFIRM_STACK_NAME: 'wrong',
    });
    assert.equal(r.status, 1, `exit 1 (stderr: ${r.stderr})`);
    assert.match(r.stdout, /Deletion cancelled/);
    const calls = readFileSync(log, 'utf8');
    assert.match(calls, /^sts get-caller-identity/m, 'the stub was used');
    for (const op of ['delete-stack', 'delete-bucket', 'delete-objects', 'list-object-versions', 'describe-stacks']) {
      assert.ok(!calls.includes(op), `no ${op} call`);
    }
    assert.ok(readFileSync(configPath).equals(before), 'js/config.js unchanged');
  } finally {
    if (!readFileSync(configPath).equals(before)) writeFileSync(configPath, before);
    rmSync(dir, { recursive: true, force: true });
  }
});
