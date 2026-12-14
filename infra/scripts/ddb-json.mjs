#!/usr/bin/env node
// DDB_Converter: turns plain JSON into DynamoDB `batch-write-item` request
// documents so the bash scripts don't need `jq`. Zero dependencies.
//
// Usage:
//   node ddb-json.mjs put    <seed-file|->   <table>
//   node ddb-json.mjs delete <scan-output|-> <table> <key-name>
//
// Each output line is one request document with at most 25 requests:
//   {"RequestItems":{"<table>":[{"PutRequest":{"Item":{...}}}, ...]}}
// Send it with `aws dynamodb batch-write-item --cli-input-json "$line"`.
// `-` reads the input from stdin. Empty input prints nothing and exits 0.

import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const BATCH_SIZE = 25;

const USAGE = [
  'Usage:',
  '  node ddb-json.mjs put    <seed-file|->   <table>',
  '  node ddb-json.mjs delete <scan-output|-> <table> <key-name>',
].join('\n');

class CliError extends Error {}

// Plain JSON value -> DynamoDB attribute value.
export function toAttr(value) {
  if (value === null) return { NULL: true };
  if (typeof value === 'string') return { S: value };
  if (typeof value === 'boolean') return { BOOL: value };
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`Unsupported number: ${value}`);
    return { N: String(value) };
  }
  if (Array.isArray(value)) return { L: value.map(toAttr) };
  if (typeof value === 'object') {
    const M = {};
    for (const [k, v] of Object.entries(value)) M[k] = toAttr(v);
    return { M };
  }
  throw new TypeError(`Unsupported value type: ${typeof value}`);
}

// DynamoDB attribute value -> plain JSON value.
export function fromAttr(attr) {
  if (attr === null || typeof attr !== 'object' || Array.isArray(attr)) {
    throw new TypeError('Attribute value must be an object');
  }
  if ('S' in attr) return attr.S;
  if ('N' in attr) return Number(attr.N);
  if ('BOOL' in attr) return attr.BOOL;
  if ('NULL' in attr) return null;
  if ('L' in attr) return attr.L.map(fromAttr);
  if ('M' in attr) {
    const out = {};
    for (const [k, v] of Object.entries(attr.M)) out[k] = fromAttr(v);
    return out;
  }
  if ('SS' in attr) return [...attr.SS];
  if ('NS' in attr) return attr.NS.map(Number);
  throw new TypeError(`Unsupported attribute type: ${Object.keys(attr).join(',')}`);
}

// Convert a plain item (top-level object) to an attribute-value map.
function itemToAttrMap(item) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) {
    throw new TypeError('Each item must be a JSON object');
  }
  return toAttr(item).M;
}

export function chunk(array, size = BATCH_SIZE) {
  if (!Number.isInteger(size) || size < 1) throw new RangeError('size must be a positive integer');
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}

function toDocs(requests, table) {
  return chunk(requests, BATCH_SIZE).map((batch) => ({ RequestItems: { [table]: batch } }));
}

// Plain items -> request documents with PutRequest entries.
export function putRequests(items, table) {
  return toDocs(items.map((item) => ({ PutRequest: { Item: itemToAttrMap(item) } })), table);
}

// Keys already in attribute-value format (e.g. {"id":{"S":"emp-1"}}) ->
// request documents with DeleteRequest entries.
export function deleteRequests(keys, table) {
  return toDocs(keys.map((Key) => ({ DeleteRequest: { Key } })), table);
}

// Parse one JSON document, or several concatenated documents (paginated
// CLI output). Returns an array of parsed values; empty input -> [].
export function parseJsonStream(text) {
  if (text.trim() === '') return [];
  try {
    return [JSON.parse(text)];
  } catch (err) {
    const parts = splitJsonValues(text);
    if (parts.length < 2) throw err;
    return parts.map((p) => JSON.parse(p));
  }
}

function splitJsonValues(text) {
  const parts = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{' || c === '[') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) parts.push(text.slice(start, i + 1));
    }
  }
  return parts;
}

function readInput(path) {
  try {
    return readFileSync(path === '-' ? 0 : path, 'utf8');
  } catch (err) {
    throw new CliError(`Cannot read input ${path === '-' ? '(stdin)' : `file "${path}"`}: ${err.code || err.message}`);
  }
}

function parseInput(text, path) {
  try {
    return parseJsonStream(text);
  } catch (err) {
    throw new CliError(`Invalid JSON in ${path === '-' ? 'stdin' : `"${path}"`}: ${err.message}`);
  }
}

function seedItems(docs) {
  const items = [];
  for (const doc of docs) {
    if (!Array.isArray(doc)) throw new CliError('Seed input must be a JSON array of items');
    items.push(...doc);
  }
  return items;
}

function scanKeys(docs, keyName) {
  const keys = [];
  for (const doc of docs) {
    const items = Array.isArray(doc) ? doc : doc?.Items;
    if (!Array.isArray(items)) throw new CliError('Scan output must contain an "Items" array');
    for (const item of items) {
      const key = item?.[keyName];
      if (!key || typeof key !== 'object') throw new CliError(`Scan item is missing key attribute "${keyName}"`);
      keys.push({ [keyName]: key });
    }
  }
  return keys;
}

// Returns the output lines for the given CLI arguments; throws CliError on bad input.
export function run(args) {
  const [mode, path, table, keyName] = args;
  let docs;
  if (mode === 'put' && args.length === 3 && path && table) {
    const items = seedItems(parseInput(readInput(path), path));
    try {
      docs = putRequests(items, table);
    } catch (err) {
      throw new CliError(`Cannot convert seed items: ${err.message}`);
    }
  } else if (mode === 'delete' && args.length === 4 && path && table && keyName) {
    docs = deleteRequests(scanKeys(parseInput(readInput(path), path), keyName), table);
  } else {
    throw new CliError(USAGE);
  }
  return docs.map((doc) => JSON.stringify(doc));
}

function main() {
  try {
    const lines = run(process.argv.slice(2));
    if (lines.length) process.stdout.write(lines.join('\n') + '\n');
  } catch (err) {
    process.stderr.write(`ddb-json: ${err instanceof CliError ? err.message : err.stack || err}\n`);
    process.exitCode = 1;
  }
}

function isEntryPoint() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryPoint()) main();
