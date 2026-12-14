import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

import { formatValue, badgeTone, humanizeKey } from '../js/format.js';
import { humanizeKey as normalizeHumanizeKey } from '../js/normalize.js';

const FORMAT_URL = new URL('../js/format.js', import.meta.url).href;

// --- formatValue: value types (Requirement 13.3, 13.4, 13.5) ---------------

test('formatValue shows "-" for null, undefined, empty string and empty array', () => {
  assert.equal(formatValue(null), '-');
  assert.equal(formatValue(undefined), '-');
  assert.equal(formatValue(''), '-');
  assert.equal(formatValue([]), '-');
});

test('formatValue formats booleans, numbers and plain strings', () => {
  assert.equal(formatValue(true), 'Yes');
  assert.equal(formatValue(false), 'No');
  assert.equal(formatValue(0), '0');
  assert.equal(formatValue(3.5), '3.5');
  assert.equal(formatValue('hello'), 'hello');
});

test('formatValue joins scalar arrays with ", "', () => {
  assert.equal(formatValue(['a', 'b', 'c']), 'a, b, c');
  assert.equal(formatValue([1, true, null]), '1, Yes, -');
});

test('formatValue summarizes object arrays as item counts', () => {
  assert.equal(formatValue([{ a: 1 }]), '1 item');
  assert.equal(formatValue([{ a: 1 }, { b: 2 }, { c: 3 }]), '3 items');
});

test('formatValue summarizes objects as field counts', () => {
  assert.equal(formatValue({ a: 1 }), '{1 field}');
  assert.equal(formatValue({ a: 1, b: 2, c: 3, d: 4 }), '{4 fields}');
  assert.equal(formatValue({}), '{0 fields}');
});

test('formatValue with forTable:false returns JSON for objects and object arrays', () => {
  assert.equal(formatValue({ a: 1 }, { forTable: false }), '{"a":1}');
  assert.equal(formatValue([{ a: 1 }], { forTable: false }), '[{"a":1}]');
  assert.equal(formatValue(['x', 'y'], { forTable: false }), 'x, y');
  assert.equal(formatValue(null, { forTable: false }), '-');
});

// --- formatValue: dates (Requirement 13.1, 13.2) ---------------------------

function runDateOnlyInTz(tz) {
  const script = `
    const { formatValue } = await import(${JSON.stringify(FORMAT_URL)});
    const got = formatValue('2026-03-01');
    const expected = new Intl.DateTimeFormat(undefined, {
      year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
    }).format(Date.UTC(2026, 2, 1));
    const enUS = new Intl.DateTimeFormat('en-US', {
      year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC',
    }).format(Date.UTC(2026, 2, 1));
    process.stdout.write(JSON.stringify({
      got, expected, enUS, offset: new Date(2026, 2, 1).getTimezoneOffset(),
    }));
  `;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: tz },
    encoding: 'utf8',
  });
  return JSON.parse(out);
}

for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati']) {
  test(`date-only 2026-03-01 stays March 1 in TZ=${tz}`, () => {
    const r = runDateOnlyInTz(tz);
    assert.notEqual(r.offset, 0, 'child process should run in a non-UTC zone');
    assert.equal(r.got, r.expected);
    assert.equal(r.enUS, 'Mar 1, 2026');
    assert.match(r.got, /\b1\b/);
    assert.match(r.got, /Mar|\b0?3\b/);
  });
}

test('date-only strings that are not real dates are returned as is', () => {
  assert.equal(formatValue('2026-02-30'), '2026-02-30');
  assert.equal(formatValue('2026-13-01'), '2026-13-01');
});

test('date-time strings use toLocaleString', () => {
  const s = '2026-03-01T10:30:00Z';
  assert.equal(formatValue(s), new Date(s).toLocaleString());
  const local = '2026-03-01T10:30';
  assert.equal(formatValue(local), new Date(local).toLocaleString());
});

test('invalid date-time strings are returned as is', () => {
  assert.equal(formatValue('2026-03-01T99:99:00'), '2026-03-01T99:99:00');
  assert.equal(formatValue('2026-03-01 notes'), '2026-03-01 notes');
});

// --- badgeTone (Requirement 13.6) ------------------------------------------

test('badgeTone maps every listed value to its colour', () => {
  const table = {
    green: ['approved', 'completed', 'closed', 'resolved', 'active', 'sent'],
    orange: ['pending', 'open', 'in_progress', 'submitted', 'medium'],
    red: ['rejected', 'cancelled', 'denied', 'high', 'urgent', 'critical'],
  };
  for (const [tone, values] of Object.entries(table)) {
    for (const v of values) {
      for (const field of ['status', 'priority', 'type']) {
        assert.equal(badgeTone(field, v), tone, `${field}=${v}`);
      }
    }
  }
});

test('badgeTone normalizes case and separators', () => {
  assert.equal(badgeTone('status', 'In Progress'), 'orange');
  assert.equal(badgeTone('status', 'in-progress'), 'orange');
  assert.equal(badgeTone('status', ' IN_PROGRESS '), 'orange');
  assert.equal(badgeTone('priority', 'HIGH'), 'red');
  assert.equal(badgeTone('Status', 'Approved'), 'green');
});

test('badgeTone returns gray for unknown values and null for other fields', () => {
  assert.equal(badgeTone('status', 'archived'), 'gray');
  assert.equal(badgeTone('type', null), 'gray');
  assert.equal(badgeTone('title', 'approved'), null);
  assert.equal(badgeTone('state', 'open'), null);
  assert.equal(badgeTone(undefined, 'open'), null);
});

// --- humanizeKey -----------------------------------------------------------

test('humanizeKey converts keys to sentence case', () => {
  assert.equal(humanizeKey('start_date'), 'Start date');
  assert.equal(humanizeKey('employeeId'), 'Employee id');
  assert.equal(humanizeKey('job-title'), 'Job title');
  assert.equal(humanizeKey('STATUS'), 'Status');
  assert.equal(humanizeKey(''), '');
});

test('format.js and normalize.js humanizeKey give identical results', () => {
  assert.equal(humanizeKey, normalizeHumanizeKey);
  const samples = [
    'start_date', 'employeeId', 'employeeID', 'job-title', 'total_count',
    'XMLHttpRequest', 'a', '', '__x__', 'first name', 'cognito:username',
  ];
  for (const key of samples) assert.equal(humanizeKey(key), normalizeHumanizeKey(key), key);
});
