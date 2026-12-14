// Entity_Function for 'job-listings' (Lambda Handler: job-listings.handler).
// Importing this module touches neither the AWS SDK nor process.env (Requirement 25.3):
// the DynamoDB-backed handler is built on the first invocation only.
import { createCrudHandler } from './lib/crud.mjs';
import { dynamoDb } from './lib/dynamo.mjs';
import { error, logError } from './lib/http.mjs';
import { byKey } from './entities.mjs';

const ENTITY_KEY = 'job-listings';
const entityConfig = byKey(ENTITY_KEY);

/** Test entry point: CRUD handler over an injected db (e.g. Fake_DB). */
export function createHandler(db, opts = {}) {
  return createCrudHandler(entityConfig, db, opts);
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
