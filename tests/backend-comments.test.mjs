// Tests for PATCH /tickets/{ticket_id}/comments (the tickets comments extension).
// Runs the tickets createHandler against the in-memory Fake_DB; no network, no AWS SDK.
//
// Shared helpers live at the top so later comment tests (invalid comment 400,
// missing ticket 404) can be appended to this file and reuse them.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createHandler, COMMENTS_RESOURCE } from '../infra/lambda/tickets.mjs';
import { byKey } from '../infra/lambda/entities.mjs';
import { CORS } from '../infra/lambda/lib/http.mjs';
import { createFakeDb } from './helpers/fake-db.mjs';
import {
  forAll, createRng, genValidBody, genId, genDateTime, genEmail, genNonBlankString, genWhitespace,
  genBlank, genJsonValue, genJsonObject, genMalformedBody,
} from './helpers/prng.mjs';

const RUNS = 100;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const TICKETS = byKey('tickets');
const ID_FIELD = TICKETS.idField; // 'ticket_id'

// ---------------------------------------------------------------------------
// Shared helpers

/** Deterministic clock: each call returns a later ISO 8601 UTC timestamp. */
function makeClock(start = Date.UTC(2026, 0, 1)) {
  let t = start;
  const clock = () => new Date((t += 1000)).toISOString();
  clock.last = () => new Date(t).toISOString();
  return clock;
}

/**
 * API Gateway proxy event for PATCH /tickets/{ticket_id}/comments.
 * `claims` is one of: a claims object, null (authorizer without claims), or
 * undefined (no requestContext at all).
 */
function commentEvent(id, body, claims) {
  const event = {
    httpMethod: 'PATCH',
    resource: COMMENTS_RESOURCE,
    path: `${TICKETS.basePath}/${encodeURIComponent(id)}/comments`,
    pathParameters: { [ID_FIELD]: id },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  };
  if (claims === null) event.requestContext = { authorizer: {} };
  else if (claims !== undefined) event.requestContext = { authorizer: { claims } };
  return event;
}

/** Existing comment entry, as an earlier PATCH would have stored it. */
function genStoredComment(rng) {
  return {
    comment: genNonBlankString(rng, { max: 40 }),
    author: rng.bool(0.8) ? genEmail(rng) : 'unknown',
    created_at: genDateTime(rng),
  };
}

/** Stored ticket: valid fields plus extras, an ID, timestamps, and maybe earlier comments. */
function genStoredTicket(rng) {
  const ts = genDateTime(rng);
  const ticket = {
    ...genValidBody(TICKETS, { extras: true })(rng),
    [ID_FIELD]: genId(rng, TICKETS.idPrefix),
    status: rng.pick(['open', 'in_progress', 'closed']),
    created_at: ts,
    updated_at: ts,
  };
  // Some tickets predate comments and have no `comments` field at all.
  if (rng.bool(0.75)) ticket.comments = Array.from({ length: rng.int(0, 4) }, () => genStoredComment(rng));
  return ticket;
}

/** Valid comment text; sometimes padded with whitespace to check it is stored untrimmed. */
function genValidComment(rng) {
  const core = genNonBlankString(rng, { max: 40 });
  if (!rng.bool(0.3)) return core;
  return genWhitespace(rng, { min: 0, max: 3 }) + core + genWhitespace(rng, { min: 0, max: 3 });
}

/**
 * Caller identity for one request: `{ claims, author }` where `author` is the
 * expected comment author. Covers an email claim and several shapes with no email.
 */
function genCaller(rng) {
  switch (rng.int(0, 4)) {
    case 0:
    case 1: {
      const email = genEmail(rng);
      return { claims: { email, sub: genId(rng) }, author: email };
    }
    case 2: return { claims: { sub: genId(rng) }, author: 'unknown' };  // claims, no email
    case 3: return { claims: null, author: 'unknown' };                 // authorizer, no claims
    default: return { claims: undefined, author: 'unknown' };          // no requestContext
  }
}

/** A table holding the target ticket plus 0-3 other tickets with distinct IDs. */
function genTable(rng) {
  const target = genStoredTicket(rng);
  const seen = new Set([target[ID_FIELD]]);
  const others = Array.from({ length: rng.int(0, 3) }, () => genStoredTicket(rng))
    .filter((o) => !seen.has(o[ID_FIELD]) && seen.add(o[ID_FIELD]));
  return { target, others };
}

const withoutCommentFields = ({ comments: _c, updated_at: _u, ...rest }) => rest;

// ---------------------------------------------------------------------------
// Properties

// Feature: hr-demo-backend, Property 16: Appending comments preserves history and length
// For any existing ticket and any sequence of N valid comments, appending them
// increases `comments` length by exactly N, keeps all earlier comments in their
// original order, sets each new comment's `author` to the caller's `email` claim (or
// `unknown` when absent), and updates the ticket `updated_at`.
// **Validates: Requirements 14.1, 14.2, 14.3, 14.6, 14.7**
test('Feature: hr-demo-backend, Property 16: Appending comments preserves history and length', async () => {
  const genCase = (rng) => {
    const { target, others } = genTable(rng);
    const requests = Array.from({ length: rng.int(1, 5) }, () => ({
      comment: genValidComment(rng),
      ...genCaller(rng),
    }));
    return { target, others, requests };
  };

  await forAll(genCase, async ({ target, others, requests }) => {
    const id = target[ID_FIELD];
    const db = createFakeDb({ idField: ID_FIELD, items: [target, ...others] });
    const now = makeClock();
    const handler = createHandler(db, { now });

    const initial = target.comments ?? [];
    const appended = [];
    let previousUpdatedAt = target.updated_at;

    for (const { comment, claims, author } of requests) {
      const before = (await db.get(id)).comments ?? [];
      const res = await handler(commentEvent(id, { comment }, claims));
      assert.equal(res.statusCode, 200, res.body);

      const ticket = JSON.parse(res.body);
      const ts = now.last();
      appended.push({ comment, author, created_at: ts });

      // Length grows by exactly one; earlier entries are unchanged and in order.
      assert.equal(ticket.comments.length, before.length + 1);
      assert.deepEqual(ticket.comments.slice(0, before.length), before);
      assert.deepEqual(ticket.comments.at(-1), { comment, author, created_at: ts });
      assert.match(ticket.comments.at(-1).created_at, ISO_UTC);

      // updated_at moves to the current time; every other field is untouched.
      assert.equal(ticket.updated_at, ts);
      assert.notEqual(ticket.updated_at, previousUpdatedAt);
      previousUpdatedAt = ticket.updated_at;
      assert.deepEqual(withoutCommentFields(ticket), withoutCommentFields(target));

      // The stored ticket equals the response.
      assert.deepEqual(await db.get(id), ticket);
    }

    // After N requests: initial history followed by the N new comments, in order.
    const stored = await db.get(id);
    assert.equal(stored.comments.length, initial.length + requests.length);
    assert.deepEqual(stored.comments, [...initial, ...appended]);

    // Other tickets in the table are untouched.
    const byId = new Map(db.snapshot().map((t) => [t[ID_FIELD], t]));
    assert.equal(byId.size, 1 + others.length);
    for (const other of others) assert.deepEqual(byId.get(other[ID_FIELD]), other);
  }, { runs: RUNS });
});

// Feature: hr-demo-backend, Property 17: Invalid comment is rejected
// For any comment that is missing, not a string, or empty after trimming,
// `PATCH /tickets/{ticket_id}/comments` on an existing ticket responds 400 with an
// Error_Body and does not change the ticket. Bodies that are not a JSON object at
// all are rejected the same way.
// **Validates: Requirements 14.4**
test('Feature: hr-demo-backend, Property 17: Invalid comment is rejected', async () => {
  // Object body whose `comment` is invalid: missing, a non-string JSON value, or blank.
  const genInvalidObjectBody = (rng) => {
    const body = rng.bool(0.5) ? genJsonObject(rng) : {};
    delete body.comment;
    switch (rng.int(0, 2)) {
      case 0: break; // missing
      case 1: {
        let v;
        do v = genJsonValue(rng, 2);
        while (typeof v === 'string');
        body.comment = v; // null, boolean, number, array, or object
        break;
      }
      default: body.comment = genBlank(rng); // '' or whitespace only
    }
    return { kind: 'object', body };
  };
  // Proxy body that is not a JSON object (absent, invalid JSON, array, scalar).
  const genNotObject = (rng) => ({ kind: 'raw', raw: genMalformedBody(rng) });

  const genCase = (rng) => {
    const { target, others } = genTable(rng);
    const request = rng.bool(0.7) ? genInvalidObjectBody(rng) : genNotObject(rng);
    return { target, others, request, caller: genCaller(rng) };
  };

  await forAll(genCase, async ({ target, others, request, caller }) => {
    const id = target[ID_FIELD];
    const db = createFakeDb({ idField: ID_FIELD, items: [target, ...others] });
    const handler = createHandler(db, { now: makeClock() });
    const before = structuredClone(db.snapshot());

    let event;
    if (request.kind === 'object') {
      event = commentEvent(id, request.body, caller.claims);
    } else {
      event = commentEvent(id, '', caller.claims);
      if (request.raw === null) delete event.body; // body absent from the proxy event
      else event.body = request.raw;
    }

    const res = await handler(event);
    assert.equal(res.statusCode, 400, res.body);

    // CORS and JSON content type on the error response.
    for (const [name, value] of Object.entries(CORS)) assert.equal(res.headers[name], value);
    assert.equal(res.headers['Content-Type'], 'application/json');

    // Error_Body: exactly { message } with a non-empty string.
    const payload = JSON.parse(res.body);
    assert.deepEqual(Object.keys(payload), ['message']);
    assert.equal(typeof payload.message, 'string');
    assert.ok(payload.message.length > 0);
    if (request.kind === 'object') assert.equal(payload.message, 'comment must be a non-empty string');

    // Nothing in the table changed, including the target ticket.
    assert.deepEqual(db.snapshot(), before);
    assert.deepEqual(await db.get(id), target);
  }, { runs: RUNS });
});

// ---------------------------------------------------------------------------
// Unit tests

// A valid comment on a ticket_id that is not in the table responds 404 with CORS
// headers and an Error_Body, and leaves the table unchanged.
// Requirements: 14.5
test('PATCH comment on a missing ticket responds 404 and changes nothing', async () => {
  const rng = createRng(4905);
  const { target, others } = genTable(rng);
  const missingId = 'TKT-does-not-exist';
  assert.ok(![target, ...others].some((t) => t[ID_FIELD] === missingId));

  const cases = [
    { name: 'non-empty table', items: [target, ...others] },
    { name: 'empty table', items: [] },
  ];

  for (const { name, items } of cases) {
    const db = createFakeDb({ idField: ID_FIELD, items });
    const handler = createHandler(db, { now: makeClock() });
    const before = structuredClone(db.snapshot());

    const res = await handler(commentEvent(
      missingId,
      { comment: 'Please check the VPN access request.' },
      { email: 'aws@cloud.vn', sub: 'sub-1' },
    ));
    assert.equal(res.statusCode, 404, `${name}: ${res.body}`);

    // CORS and JSON content type on the error response.
    for (const [header, value] of Object.entries(CORS)) assert.equal(res.headers[header], value, name);
    assert.equal(res.headers['Content-Type'], 'application/json', name);

    // Error_Body: exactly { message } with a non-empty string.
    const payload = JSON.parse(res.body);
    assert.deepEqual(Object.keys(payload), ['message'], name);
    assert.equal(typeof payload.message, 'string', name);
    assert.ok(payload.message.length > 0, name);

    // No ticket was created for the missing ID, and nothing else changed.
    assert.equal(await db.get(missingId), null, name);
    assert.deepEqual(db.snapshot(), before, name);
  }
});
