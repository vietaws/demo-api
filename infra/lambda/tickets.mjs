// Entity_Function for 'tickets' (Lambda Handler: tickets.handler).
// Base CRUD plus the comments extension:
//   PATCH /tickets/{ticket_id}/comments   append { comment, author, created_at } (Requirement 14)
// Importing this module touches neither the AWS SDK nor process.env (Requirement 25.3):
// the DynamoDB-backed handler is built on the first invocation only.
import { createCrudHandler } from './lib/crud.mjs';
import { dynamoDb } from './lib/dynamo.mjs';
import { HttpError, json, error, parseJsonObject, callerEmail, logError } from './lib/http.mjs';
import { byKey } from './entities.mjs';

const ENTITY_KEY = 'tickets';
const entityConfig = byKey(ENTITY_KEY);

export const COMMENTS_RESOURCE = `${entityConfig.basePath}/{${entityConfig.idField}}/comments`;

// Path parameter, URI-decoded like the CRUD core's item routes.
function ticketId(event, idField) {
  const raw = (event.pathParameters || {})[idField];
  if (typeof raw !== 'string' || raw === '') throw new HttpError(400, `Missing ${idField}`);
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * PATCH /tickets/{ticket_id}/comments (Requirements 14.1-14.6).
 * Validates the body before the lookup so an invalid comment never changes the ticket.
 */
export async function addComment(event, { entityConfig: cfg, db, now }) {
  const id = ticketId(event, cfg.idField);
  const body = parseJsonObject(event);
  const { comment } = body;
  if (typeof comment !== 'string' || comment.trim() === '') {
    throw new HttpError(400, 'comment must be a non-empty string');
  }

  const ticket = await db.get(id);
  if (!ticket) throw new HttpError(404, 'Item not found');

  const ts = now();
  const earlier = Array.isArray(ticket.comments) ? ticket.comments : [];
  const updated = {
    ...ticket,
    [cfg.idField]: id,
    comments: [...earlier, { comment, author: callerEmail(event), created_at: ts }],
    updated_at: ts,
  };
  await db.update(id, updated); // HttpError(404) if deleted in between
  return json(200, updated);
}

/** Test entry point: tickets handler over an injected db (e.g. Fake_DB). */
export function createHandler(db, opts = {}) {
  return createCrudHandler(entityConfig, db, {
    ...opts,
    extraRoutes: [
      { method: 'PATCH', resource: COMMENTS_RESOURCE, handler: addComment },
      ...(opts.extraRoutes || []),
    ],
  });
}

let live; // built on first invocation

/** Lambda entry point. */
export async function handler(event) {
  if (!live) {
    try {
      live = createHandler(dynamoDb(process.env.TABLE_NAME, entityConfig.idField));
    } catch (err) {
      // e.g. TABLE_NAME unset: answer 500 and retry the build on the next call.
      logError(err);
      return error(500, 'Internal server error');
    }
  }
  return live(event);
}
