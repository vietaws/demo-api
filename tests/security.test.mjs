import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const jsDir = join(root, 'js');

const FORBIDDEN = ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval('];

function listFiles(dir) {
  return readdirSync(dir, { recursive: true })
    .map((name) => join(dir, String(name)))
    .filter((path) => statSync(path).isFile());
}

test('js/ contains no HTML string APIs or eval', () => {
  const files = listFiles(jsDir);
  assert.ok(files.length > 0, 'expected at least one file under js/');

  const findings = [];
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const word of FORBIDDEN) {
        if (line.includes(word)) findings.push(`${relative(root, file)}:${i + 1} uses ${word}`);
      }
    });
  }
  assert.deepEqual(findings, []);
});

test('api-details.txt is git-ignored and not deployed', () => {
  const ignore = readFileSync(join(root, '.gitignore'), 'utf8').split(/\r?\n/).map((l) => l.trim());
  assert.ok(ignore.includes('api-details.txt'), '.gitignore must list api-details.txt');
  const deployed = [join(root, 'index.html'), ...listFiles(join(root, 'css')), ...listFiles(jsDir)].map((p) => relative(root, p));
  assert.ok(!deployed.some((p) => p.endsWith('api-details.txt')), 'api-details.txt must not be in the deployed files');
});
