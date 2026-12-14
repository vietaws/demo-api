import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { ENTITIES, byKey } from '../infra/lambda/entities.mjs';
import { YEARLY_ALLOWANCE } from '../infra/lambda/time-off.mjs';

// Seed file names equal the registry keys: infra/seed/<key>.json.
const seed = Object.fromEntries(
  ENTITIES.map((e) => [
    e.key,
    JSON.parse(readFileSync(new URL(`../infra/seed/${e.key}.json`, import.meta.url), 'utf8')),
  ]),
);

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const ALLOWED_DOMAIN = /^(?:[a-z0-9-]+\.)*(?:example\.com|cloud\.vn)$/;

const isBlank = (v) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// Collects every string value nested anywhere inside a value.
function strings(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) value.forEach((v) => strings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => strings(v, out));
  return out;
}

for (const entity of ENTITIES) {
  const items = seed[entity.key];

  // Requirement 21.1, 25.4
  test(`${entity.key} seed: is an array of 5 to 10 items`, () => {
    assert.ok(Array.isArray(items), `${entity.key}.json is not an array`);
    assert.ok(items.length >= 5 && items.length <= 10, `${entity.key}.json has ${items.length} items`);
  });

  // Requirement 21.2, 25.4
  test(`${entity.key} seed: IDs are unique and start with ${entity.idPrefix}`, () => {
    const ids = items.map((item) => item[entity.idField]);
    for (const id of ids) {
      assert.equal(typeof id, 'string', `${entity.idField} is not a string: ${JSON.stringify(id)}`);
      assert.ok(id.startsWith(entity.idPrefix) && id.length > entity.idPrefix.length, `bad ID ${id}`);
    }
    assert.equal(new Set(ids).size, ids.length, `duplicate ${entity.idField} in ${entity.key}.json`);
  });

  // Requirement 21.2, 25.4
  test(`${entity.key} seed: every required create field is present and non-blank`, () => {
    for (const item of items) {
      for (const field of entity.required) {
        assert.ok(!isBlank(item[field]), `${item[entity.idField]} has blank ${field}`);
      }
    }
  });

  // Requirement 21.2 (server-managed timestamps), 25.4
  test(`${entity.key} seed: created_at and updated_at are ISO UTC timestamps`, () => {
    for (const item of items) {
      for (const field of ['created_at', 'updated_at']) {
        assert.match(String(item[field]), ISO_UTC, `${item[entity.idField]} ${field}`);
        assert.ok(!Number.isNaN(Date.parse(item[field])), `${item[entity.idField]} ${field} is not a date`);
      }
    }
  });
}

// Requirement 21.2, 25.4
test('emails seed: every `to` is a non-empty array of non-blank strings', () => {
  for (const item of seed.emails) {
    assert.ok(Array.isArray(item.to) && item.to.length > 0, `${item.message_id} has no recipients`);
    for (const addr of item.to) {
      assert.ok(typeof addr === 'string' && addr.trim() !== '', `${item.message_id} has a blank recipient`);
    }
  }
});

// Requirement 21.3, 25.4
test('time-off and ticket seed items link to an existing employee_id', () => {
  const employeeIds = new Set(seed.employees.map((e) => e[byKey('employees').idField]));
  for (const key of ['time-off', 'tickets']) {
    const { idField } = byKey(key);
    for (const item of seed[key]) {
      assert.ok(employeeIds.has(item.employee_id), `${item[idField]} links to unknown ${item.employee_id}`);
    }
  }
});

// Requirement 21.4, 25.4
test('employees seed: exactly one employee has email aws@cloud.vn', () => {
  assert.equal(seed.employees.filter((e) => e.email === 'aws@cloud.vn').length, 1);
});

// Requirement 21.5, 25.4
test('time-off seed: at least one item is approved', () => {
  assert.ok(seed['time-off'].some((item) => item.status === 'approved'));
});

// Requirement 21.6, 25.4
test('every email address in any seed file uses example.com or cloud.vn', () => {
  for (const entity of ENTITIES) {
    for (const s of strings(seed[entity.key])) {
      for (const addr of s.match(EMAIL) ?? []) {
        const domain = addr.split('@')[1].toLowerCase();
        assert.match(domain, ALLOWED_DOMAIN, `${entity.key}.json contains ${addr}`);
      }
    }
  }
});

// Requirement 21.6, 25.4. Fictional names cannot be proven by code; this checks the
// name fields are present so a reviewer has something to read.
test('employees seed: every employee has a non-blank first and last name', () => {
  for (const e of seed.employees) {
    assert.ok(!isBlank(e.first_name) && !isBlank(e.last_name), `${e.employee_id} has a blank name`);
  }
});

// Requirement 13.1, 25.4
test('every seed time-off type has a YEARLY_ALLOWANCE entry', () => {
  const types = new Set(seed['time-off'].map((item) => item.type));
  for (const type of types) {
    assert.ok(Object.hasOwn(YEARLY_ALLOWANCE, type), `no allowance for time-off type ${type}`);
  }
});
