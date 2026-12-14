// Unit tests for js/settings.js. Dummy values only; never real connection details.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  SETTINGS_KEY,
  normalizeBaseUrl,
  regionFromUrl,
  validateSettings,
  loadSettings,
  saveSettings,
  clearSettings,
} from '../js/settings.js';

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

const VALID = Object.freeze({
  apiBaseUrl: 'https://abc123.execute-api.us-west-2.amazonaws.com/prod',
  region: 'us-west-2',
  clientId: 'dummyclientid123',
  clientSecret: 'dummysecret456',
});

describe('validateSettings: API Base URL', () => {
  test('accepts an https URL', () => {
    const r = validateSettings(VALID);
    assert.equal(r.valid, true);
    assert.deepEqual(r.errors, {});
    assert.equal(r.value.apiBaseUrl, 'https://abc123.execute-api.us-west-2.amazonaws.com/prod/');
  });

  test('rejects http://', () => {
    const r = validateSettings({ ...VALID, apiBaseUrl: 'http://abc123.execute-api.us-west-2.amazonaws.com/prod' });
    assert.equal(r.valid, false);
    assert.ok(r.errors.apiBaseUrl);
  });

  test('rejects a garbage value', () => {
    const r = validateSettings({ ...VALID, apiBaseUrl: 'not a url' });
    assert.equal(r.valid, false);
    assert.ok(r.errors.apiBaseUrl);
  });

  for (const missing of [undefined, null, '', '   ']) {
    test(`rejects a missing URL (${JSON.stringify(missing)})`, () => {
      const r = validateSettings({ ...VALID, apiBaseUrl: missing });
      assert.equal(r.valid, false);
      assert.ok(r.errors.apiBaseUrl);
    });
  }

  test('only reports the invalid field', () => {
    const r = validateSettings({ ...VALID, apiBaseUrl: 'http://x.example.com' });
    assert.deepEqual(Object.keys(r.errors), ['apiBaseUrl']);
  });
});

describe('validateSettings: region', () => {
  for (const region of ['us-west-2', 'ap-southeast-1', 'us-gov-west-1', ' us-west-2 ']) {
    test(`accepts ${JSON.stringify(region)}`, () => {
      const r = validateSettings({ ...VALID, region });
      assert.equal(r.valid, true, JSON.stringify(r.errors));
      assert.equal(r.value.region, region.trim());
    });
  }

  for (const region of ['US-WEST-2', 'us-west', 'uswest2', 'us-west-', 'u-west-2', 'us-west-22', '']) {
    test(`rejects ${JSON.stringify(region)}`, () => {
      const r = validateSettings({ ...VALID, region });
      assert.equal(r.valid, false);
      assert.ok(r.errors.region);
    });
  }
});

describe('validateSettings: Client ID and Client Secret', () => {
  for (const v of ['', '   ', '\t\n', undefined, null]) {
    test(`rejects clientId = ${JSON.stringify(v)}`, () => {
      const r = validateSettings({ ...VALID, clientId: v });
      assert.equal(r.valid, false);
      assert.ok(r.errors.clientId);
      assert.deepEqual(Object.keys(r.errors), ['clientId']);
    });
  }

  // Requirement 22.8: the client secret is optional.
  for (const v of ['', '   ', '\t\n', undefined, null]) {
    test(`accepts clientSecret = ${JSON.stringify(v)} as empty`, () => {
      const r = validateSettings({ ...VALID, clientSecret: v });
      assert.equal(r.valid, true);
      assert.deepEqual(r.errors, {});
      assert.equal(r.value.clientSecret, '');
    });
  }

  test('trims surrounding whitespace', () => {
    const r = validateSettings({ ...VALID, clientId: '  id1  ', clientSecret: ' s1 ' });
    assert.equal(r.valid, true);
    assert.equal(r.value.clientId, 'id1');
    assert.equal(r.value.clientSecret, 's1');
  });

  test('handles undefined/null input without throwing', () => {
    assert.equal(validateSettings().valid, false);
    assert.equal(validateSettings(null).valid, false);
  });
});

describe('regionFromUrl', () => {
  test('extracts the region from an API Gateway URL', () => {
    assert.equal(regionFromUrl('https://abc123.execute-api.us-west-2.amazonaws.com/prod'), 'us-west-2');
  });

  test('extracts a -gov region', () => {
    assert.equal(regionFromUrl('https://abc123.execute-api.us-gov-west-1.amazonaws.com/prod'), 'us-gov-west-1');
  });

  test('returns null for a non-AWS URL', () => {
    assert.equal(regionFromUrl('https://example.com/prod'), null);
  });

  test('returns null for an AWS-lookalike host', () => {
    assert.equal(regionFromUrl('https://abc.us-west-2.amazonaws.com.evil.example/prod'), null);
  });

  test('returns null for garbage or empty input', () => {
    assert.equal(regionFromUrl('not a url'), null);
    assert.equal(regionFromUrl(''), null);
    assert.equal(regionFromUrl(undefined), null);
  });
});

describe('normalizeBaseUrl', () => {
  const base = 'https://abc123.execute-api.us-west-2.amazonaws.com';
  for (const suffix of ['/prod', '/prod/', '/prod//']) {
    test(`${suffix} -> /prod/`, () => {
      assert.equal(normalizeBaseUrl(base + suffix), base + '/prod/');
    });
  }

  test('trims whitespace', () => {
    assert.equal(normalizeBaseUrl(`  ${base}/prod  `), base + '/prod/');
  });
});

describe('saveSettings / loadSettings / clearSettings', () => {
  test('round trip stores normalized values', () => {
    const storage = memoryStorage();
    const saved = saveSettings({ ...VALID, apiBaseUrl: VALID.apiBaseUrl + '//', clientId: ' dummyclientid123 ' }, storage);
    const expected = { ...VALID, apiBaseUrl: VALID.apiBaseUrl + '/' };
    assert.deepEqual(saved, expected);
    assert.deepEqual(loadSettings(storage), expected);
    assert.deepEqual(JSON.parse(storage.getItem(SETTINGS_KEY)), expected);
  });

  test('clearSettings removes stored settings', () => {
    const storage = memoryStorage();
    saveSettings(VALID, storage);
    clearSettings(storage);
    assert.equal(storage.getItem(SETTINGS_KEY), null);
    assert.equal(loadSettings(storage), null);
  });

  test('clearSettings leaves other keys alone', () => {
    const storage = memoryStorage({ other: 'x' });
    saveSettings(VALID, storage);
    clearSettings(storage);
    assert.equal(storage.getItem('other'), 'x');
  });

  test('saveSettings throws on invalid input and stores nothing', () => {
    const storage = memoryStorage();
    assert.throws(
      () => saveSettings({ ...VALID, apiBaseUrl: 'http://x.example.com', clientSecret: '' }, storage),
      (err) => {
        assert.ok(err.errors.apiBaseUrl);
        assert.equal(err.errors.clientSecret, undefined);
        return true;
      },
    );
    assert.equal(storage.getItem(SETTINGS_KEY), null);
    assert.equal(storage.size, 0);
  });

  test('saveSettings error message does not contain values', () => {
    const storage = memoryStorage();
    try {
      saveSettings({ ...VALID, region: 'BAD' }, storage);
      assert.fail('expected throw');
    } catch (err) {
      assert.ok(!err.message.includes(VALID.clientSecret));
      assert.ok(!err.message.includes('BAD'));
    }
  });

  test('invalid save does not overwrite existing settings', () => {
    const storage = memoryStorage();
    saveSettings(VALID, storage);
    assert.throws(() => saveSettings({ ...VALID, clientId: '' }, storage));
    assert.deepEqual(loadSettings(storage), { ...VALID, apiBaseUrl: VALID.apiBaseUrl + '/' });
  });

  test('loadSettings returns null when nothing is stored', () => {
    assert.equal(loadSettings(memoryStorage()), null);
  });

  for (const raw of ['{not json', 'null', '[]', '"a string"', '42']) {
    test(`loadSettings returns null for stored ${JSON.stringify(raw)}`, () => {
      assert.equal(loadSettings(memoryStorage({ [SETTINGS_KEY]: raw })), null);
    });
  }

  test('loadSettings returns null when storage throws', () => {
    const storage = {
      getItem() {
        throw new Error('denied');
      },
    };
    assert.equal(loadSettings(storage), null);
  });
});
