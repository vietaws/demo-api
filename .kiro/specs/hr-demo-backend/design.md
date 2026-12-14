# Design Document

## Overview

HR Demo Backend replaces the external Workshop HR System API with a stack the team owns in the Singapore region (`ap-southeast-1`). It serves the existing read-only HR Viewer frontend from six isolated Lambda functions behind one API Gateway REST API, with Amazon Cognito protecting every method and six DynamoDB tables holding the data. One CloudFormation template defines all backend resources. An interactive bash script deploys, updates, or deletes the stack and wires the frontend to the live endpoint; a second script restores demo data.

The design has four parts:

1. **Infrastructure** — `infra/cfn.yaml` defines the user pool, app client, six functions, six tables, their IAM roles and log groups, the REST API with routes and authorizer, CORS, and stack outputs.
2. **Lambda code** — a small shared library (`lib/http.mjs`, `lib/crud.mjs`, `lib/dynamo.mjs`) plus one thin module per entity. The CRUD core is a pure function of an injected database interface, so backend tests run under `node --test` with an in-memory `Fake_DB` and no AWS SDK installed.
3. **Scripts and data** — `deploy-infra.sh`, `reset-data.sh`, the `ddb-json.mjs` converter, and per-entity seed files.
4. **Frontend wiring** — settings logic moves from `js/config.js` to a new `js/settings.js`; `js/config.js` becomes a generated `APP_CONFIG` module written by the deploy script; sign-in tolerates an app client with no secret.

### Key design decisions

| Decision | Choice | Rationale |
|---|---|---|
| Compute | One Lambda per entity (six functions) | Requirement 5/6 ask for per-entity isolation and least-privilege IAM. One function per table keeps each role scoped to one table ARN and keeps each handler small. |
| CRUD core | Pure `createCrudHandler(entityConfig, db)` with injected `db` | Lets backend tests exercise all branches against `Fake_DB` with no network and no AWS SDK (Requirement 25.2, 25.3). |
| SDK loading | Lazy `import()` of `@aws-sdk/lib-dynamodb` inside the first DynamoDB call | Modules import cleanly in Node without the SDK installed (Requirement 25.3). The `nodejs24.x` runtime bundles AWS SDK for JavaScript v3, so no dependency is packaged. |
| Runtime | `nodejs24.x` | Requirement 5.2. Current supported Lambda runtime on Amazon Linux 2023 ([Supported runtimes](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtimes.html)). Handlers are `async` — callback-style handlers are deprecated on Node.js 24+. |
| Authorizer | API Gateway `COGNITO_USER_POOLS` authorizer on the `Authorization` header | Requirement 7.4/7.8. Claims arrive at the handler in `event.requestContext.authorizer.claims` ([proxy integration claims](https://docs.aws.amazon.com/apigateway/latest/developerguide/rest-api-jwt-authorizer-claims.html)), which the tickets function reads for the comment author. |
| Redeploy after update | Script calls `aws apigateway create-deployment` after `cloudformation deploy` | `AWS::ApiGateway::Deployment` is created once; changing methods on an existing API does not force a new deployment unless the logical ID changes, so the script explicitly redeploys the `prod` stage (Requirement 17.4). |
| Packaging | `aws cloudformation package` → script-managed artifact bucket | Requirement 5.6/17.1-17.2. The bucket lives outside the stack so `Delete all` can empty and remove it independently. |
| Testing of logic | Hand-rolled seeded generators + `node:test` | The repo has zero npm dependencies (`package.json` has no `dependencies`). A tiny seeded PRNG keeps property tests dependency-free and reproducible, consistent with the frontend. |
| No `jq` | Parse with `--query`/`--output text` or Node | Requirement 16.7. `ddb-json.mjs` covers the JSON shaping the scripts need. |

### Resolved decisions

- **`amplify.yml` and the root-file rule.** Requirement 24.1 forbids new files at the repository root, and `js/config.js` is generated rather than new, so it is unaffected. The existing `amplify.yml` stays at the root unchanged as the kept build spec. It deploys the static site and lists `js/**/*`, which already covers the generated `js/config.js`.
- **Committing `js/config.js`.** The generated `js/config.js` is committed, not git-ignored. After a deploy, the user commits the file so a Git-connected Amplify build serves the deployed values. The committed copy holds either four empty strings (fresh clone, or after `Delete all`) or the deployed public values in the formats of Requirement 22.4: `apiBaseUrl` as `https://<api-id>.execute-api.<region>.amazonaws.com/prod/`, `region` as an AWS region code, `userPoolId` as `<region>_<id>`, and `clientId` as an alphanumeric string. These are public identifiers. The file never holds a client secret or credentials (Requirements 22.3, 26.1, 26.2).

## Architecture

```mermaid
flowchart TB
  subgraph Browser["HR Viewer (static, read-only)"]
    APP[js/app.js, api.js]
    CFG[js/config.js APP_CONFIG]
    SET[js/settings.js]
    AUTH[js/auth.js]
  end

  subgraph Cognito["Amazon Cognito"]
    UP[User_Pool]
    AC[App_Client no secret]
  end

  subgraph API["API Gateway REST API (prod stage)"]
    AUTHZ[Cognito authorizer]
    R1[/employees .../]
    R2[/job-listings .../]
    R3[/time-off + balance/]
    R4[/tickets + comments/]
    R5[/emails .../]
    R6[/calendar/events .../]
    OPT[OPTIONS mock per resource]
    GR[GatewayResponses 4XX/5XX + CORS]
  end

  subgraph Lambda["AWS Lambda (nodejs24.x), one per entity"]
    F1[employees]
    F2[job-listings]
    F3[time-off]
    F4[tickets]
    F5[emails]
    F6[calendar]
  end

  subgraph DDB["DynamoDB, one table per entity"]
    T1[(employees)]
    T2[(job-listings)]
    T3[(time-off)]
    T4[(tickets)]
    T5[(emails)]
    T6[(calendar)]
  end

  AUTH -->|InitiateAuth| AC
  AC --- UP
  APP -->|GET + Bearer token| AUTHZ
  AUTHZ -->|validate against| UP
  AUTHZ --> R1 & R2 & R3 & R4 & R5 & R6
  R1 --> F1 --> T1
  R2 --> F2 --> T2
  R3 --> F3 --> T3
  R4 --> F4 --> T4
  R5 --> F5 --> T5
  R6 --> F6 --> T6
```

### Deploy and delete flow

```mermaid
sequenceDiagram
  participant U as Operator
  participant D as deploy-infra.sh
  participant S3 as Artifact_Bucket
  participant CFN as CloudFormation
  participant APIGW as API Gateway
  participant COG as Cognito
  participant CFG as js/config.js

  U->>D: run script
  D->>D: set -euo pipefail; check aws v2 + node >= 20
  D->>CFN: aws sts get-caller-identity (print account, region, stack)
  D->>D: enforce vietvn-demo- prefix
  D->>U: menu 1) Deploy  2) Delete all
  alt Deploy
    D->>S3: create bucket if absent (BPA + SSE-S3)
    D->>S3: cloudformation package
    D->>CFN: cloudformation deploy (CAPABILITY_IAM, --no-fail-on-empty-changeset)
    D->>APIGW: create-deployment (prod)
    D->>CFN: read outputs
    D->>COG: create Default_User if absent; set permanent password (set +x)
    D->>CFG: write APP_CONFIG from outputs
    D->>CFN: seed tables if all empty (shared seed lib)
    D->>U: print URL, username, password, run/reset commands
  else Delete all
    D->>U: type stack name to confirm
    D->>CFN: delete-stack + wait
    D->>S3: delete all objects/versions, delete bucket
    D->>CFG: rewrite APP_CONFIG with empty strings
  end
```

## Components and Interfaces

### Repository layout

```
infra/
  cfn.yaml                    Infra_Template
  deploy-infra.sh             Deploy_Script (menu: 1 Deploy, 2 Delete all)
  reset-data.sh               Reset_Script
  lib/
    seed-lib.sh               shared seeding used by both scripts (Req 19.10)
    aws-helpers.sh            name/region resolution, prefix check, output reads
  lambda/
    entities.mjs              Entity_Registry
    http.mjs                  response envelope, CORS, body parse, error mapping
    crud.mjs                  createCrudHandler(entityConfig, db)
    dynamo.mjs                lazy DocumentClient adapter implementing the db interface
    employees.mjs             handler = createCrudHandler(employees, dynamoDb())
    job-listings.mjs
    time-off.mjs              CRUD + GET /time-off/balance
    tickets.mjs               CRUD + PATCH /tickets/{ticket_id}/comments
    emails.mjs
    calendar.mjs
  seed/
    employees.json ... calendar.json
  scripts/
    ddb-json.mjs              DDB_Converter (put/delete modes, batches of 25)
js/
  settings.js                 Settings_Module (moved from config.js)
  config.js                   Config_Module (generated APP_CONFIG)
tests/
  backend-*.test.mjs          backend unit + property tests
```

Entity-specific module paths use `lib/` placed at the function package root. Because `cloudformation package` uploads the `infra/lambda/` directory, every module resolves with relative imports (`./lib/...` from each entity module, or siblings directly). The template sets each function `Handler` to `<entity>.handler`.

### `infra/lambda/entities.mjs` — Entity_Registry

Single source of truth shared by the handlers, the template-equality tests, and the registry/`js/entities.js` equality test.

```js
export const ENTITIES = [
  { key: 'employees',    basePath: '/employees',        idField: 'employee_id', listKey: 'employees',
    idPrefix: 'EMP-',    required: ['first_name','last_name','email','department'] },
  { key: 'job-listings', basePath: '/job-listings',     idField: 'job_id',      listKey: 'job_listings',
    idPrefix: 'JOB-',    required: ['title','department','location','description'] },
  { key: 'time-off',     basePath: '/time-off',         idField: 'request_id',  listKey: 'requests',
    idPrefix: 'TO-',     required: ['start_date','end_date','type','reason'], defaults: { status: 'pending' } },
  { key: 'tickets',      basePath: '/tickets',          idField: 'ticket_id',   listKey: 'tickets',
    idPrefix: 'TKT-',    required: ['title','description','category'], defaults: { status: 'open' } },
  { key: 'emails',       basePath: '/emails',           idField: 'message_id',  listKey: 'emails',
    idPrefix: 'MSG-',    required: ['to','subject','body'] },
  { key: 'calendar',     basePath: '/calendar/events',  idField: 'event_id',    listKey: 'events',
    idPrefix: 'EVT-',    required: ['title','start_time','end_time'] },
];
export const byKey = (k) => ENTITIES.find((e) => e.key === k);
```

`required` for each entity is taken from the matching `POST` request body `required` list in `api-schema.json` (Requirement 10.1); a backend test asserts this equality so the two never drift.

### `infra/lambda/http.mjs` — response and request helpers

```js
// CORS headers added to every response (Requirement 8.1).
export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization,Content-Type',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
};

// Build an API Gateway proxy response. json() always sets Content-Type application/json + CORS.
export function json(statusCode, bodyObj);         // bodyObj -> JSON string; 204 -> empty body
export function error(statusCode, message);        // -> json(statusCode, { message })
export function noContent();                        // 204, empty body, CORS

// Parse and validate a proxy request body. Throws HttpError(400) when not a JSON object.
export function parseJsonObject(event);             // returns a plain object or throws

export class HttpError extends Error { constructor(statusCode, message) }

// Caller email from the authorizer claims, or 'unknown' (Requirement 14.2/14.3).
export function callerEmail(event);                 // event.requestContext.authorizer.claims.email || 'unknown'

// Never include tokens, the Authorization header, or stack traces (Requirement 15.4).
export function logError(err);                      // logs err.message only, not err.stack or the event
```

`HttpError` lets the CRUD core signal 400/404/405 with a message; any other thrown error is mapped to a generic 500 by the top-level wrapper, which also logs via `logError`.

### `infra/lambda/crud.mjs` — pure CRUD core

`createCrudHandler(entityConfig, db, opts)` returns an `async (event) => response`. It routes on `event.httpMethod` and `event.resource`/`event.pathParameters`, never touching AWS directly — all persistence goes through the injected `db`. `opts` carries `now()` (clock) and `newId()` (ID generator) so tests inject deterministic values.

```
db interface (both DocumentClient adapter and Fake_DB implement it):
  get(id)                      -> item | null
  put(item)                    -> void            (unconditional write)
  create(item)                 -> void            (conditional: fails if id exists)
  update(id, item)             -> void            (conditional: must exist, else NotFound)
  delete(id)                   -> void            (conditional: must exist, else NotFound)
  scan({ limit, startKey })    -> { items, lastKey }   (one page; lastKey null when done)
  count()                      -> number          (employees total_count)
```

Routing table built from `entityConfig`:

| Method + resource | Handler action |
|---|---|
| `GET {basePath}` | list (paginate for employees; whole table otherwise) |
| `POST {basePath}` | create |
| `GET {basePath}/{id}` | get one |
| `PUT {basePath}/{id}` | update (merge) |
| `DELETE {basePath}/{id}` | delete |
| `GET /time-off/balance` | balance (time-off extension) |
| `PATCH /tickets/{ticket_id}/comments` | add comment (tickets extension) |
| any other method on a known path | 405 |

The time-off and tickets modules compose the base handler with their extra route before falling through to 405.

### Pagination (`next_token`)

`next_token` is the base64url encoding of the DynamoDB `LastEvaluatedKey` JSON (`{ "<idField>": "<value>" }`). The handler decodes it to `ExclusiveStartKey`; a value that does not base64url-decode to a JSON object yields HTTP 400 (Requirement 9.8). `limit` defaults to 50, is clamped to the integer range 1-100, and anything outside that range is a 400. For non-employee entities the list route returns the full table in one response under the entity `listKey` with no pagination, matching the current frontend's non-paginated reads.

### `infra/lambda/dynamo.mjs` — DocumentClient adapter

```js
let docClient;                       // created on first use
async function client() {
  if (!docClient) {
    const { DynamoDBClient } = await import('@aws-sdk/client-dynamodb');     // lazy (Req 25.3)
    const { DynamoDBDocumentClient } = await import('@aws-sdk/lib-dynamodb');
    docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));
  }
  return docClient;
}
export function dynamoDb(tableName, idField) { /* returns the db interface above */ }
```

`create`/`update`/`delete` use `ConditionExpression` on the key (`attribute_not_exists` for create, `attribute_exists` for update/delete) and translate a `ConditionalCheckFailedException` into `HttpError(404)` (update/delete) or a retry with a fresh ID (create).

### `infra/scripts/ddb-json.mjs` — DDB_Converter

CLI with two modes plus a reusable round-trippable core:

```
node ddb-json.mjs put    <seed-file.json>                 -> batch-write-item request docs (PutRequest)
node ddb-json.mjs delete <scan-output.json> <key-name>    -> batch-write-item request docs (DeleteRequest)

exports: toAttr(value), fromAttr(attr), chunk(array, 25), putRequests(items, table), deleteRequests(keys, table)
```

`toAttr`/`fromAttr` convert between plain JSON (string, number, boolean, null, array, nested object) and DynamoDB attribute-value format and are exact inverses (Requirement 20.5). Missing or invalid input prints to stderr and exits non-zero (Requirement 20.6).

### `js/settings.js` — Settings_Module

Receives everything currently in `js/config.js`: `SETTINGS_KEY`, `TOKEN_TYPE_KEY`, `normalizeBaseUrl`, `regionFromUrl`, `validateSettings`, `saveSettings`, `clearSettings`, and a `loadSettings` extended to fall back to `APP_CONFIG`:

```js
import { APP_CONFIG } from './config.js';
export function loadSettings(storage = globalThis.localStorage) {
  const stored = readStored(storage);                 // existing behavior
  if (stored) return stored;                          // Req 22.5
  if (APP_CONFIG.apiBaseUrl && APP_CONFIG.clientId)   // Req 22.6
    return { apiBaseUrl: APP_CONFIG.apiBaseUrl, region: APP_CONFIG.region,
             clientId: APP_CONFIG.clientId, clientSecret: '' };
  return null;                                        // Req 22.7 -> first-run Settings screen
}
```

`validateSettings` treats `clientSecret` as optional (Requirement 22.8). `js/app.js`, `js/api.js`, `js/ui/settings-view.js`, and the test suite import settings logic from `./settings.js` instead of `./config.js` (Requirement 22.2).

### `js/config.js` — Config_Module (generated)

```js
export const APP_CONFIG = { apiBaseUrl: '', region: '', userPoolId: '', clientId: '' };
```

The committed copy holds either four empty strings or the deployed public values in the Requirement 22.4 formats. The deploy script rewrites it from stack outputs, and the user commits it after deploying so Git-connected Amplify builds get the values. `Delete all` resets it to empty strings. It exports only these four keys (Requirement 22.3) and never a client secret (Requirement 26.2).

### `js/auth.js` — secret-optional sign-in

`signIn`/`renewSession` omit the `SECRET_HASH` auth parameter when `settings.clientSecret` is empty, and include it (unchanged) when non-empty (Requirement 23.1/23.2). The `secretHash` helper and the non-empty path stay as they are so existing tests pass with only import-path updates.

## Data Models

### Stored Item (all entities)

Every stored item has the entity ID field (`<idPrefix><random>`), `created_at`, and `updated_at` in ISO 8601 UTC, plus the entity's own fields.

| Entity | Key field | Server fields | Notable fields |
|---|---|---|---|
| employees | `employee_id` (`EMP-`) | `created_at`, `updated_at` | `first_name`, `last_name`, `email`, `department`, `position?` |
| job-listings | `job_id` (`JOB-`) | `created_at`, `updated_at` | `title`, `department`, `location`, `description` |
| time-off | `request_id` (`TO-`) | `created_at`, `updated_at`, `status=pending` | `start_date`, `end_date`, `type`, `reason`, `employee_id` |
| tickets | `ticket_id` (`TKT-`) | `created_at`, `updated_at`, `status=open`, `comments[]` | `title`, `description`, `category`, `priority?`, `employee_id` |
| emails | `message_id` (`MSG-`) | `created_at`, `updated_at` | `to[]`, `subject`, `body` |
| calendar | `event_id` (`EVT-`) | `created_at`, `updated_at` | `title`, `start_time`, `end_time`, `location?` |

### DynamoDB table

Each `Entity_Table` is named `${StackName}-<entity>` with on-demand billing and a single string partition key equal to the entity's ID field (Requirement 5.3). No sort key, no secondary indexes.

### Comment (tickets)

```
{ comment: string, author: string (email claim or 'unknown'), created_at: ISO-8601-UTC }
```

Appended to the ticket's `comments` array in order; appending sets the ticket `updated_at` (Requirement 14.1/14.6).

### Balance response (time-off)

```
{ "<type>": { allowance: number, used: number, remaining: allowance - used }, ... , employee_id?: string }
```

`used` sums, over items with `status === 'approved'`, the inclusive day count from `start_date` to `end_date`; non-approved items contribute zero (Requirement 13.2/13.3/13.5). An `employee_id` query parameter filters items and echoes the id (Requirement 13.4).

### APP_CONFIG

```
{ apiBaseUrl: string, region: string, userPoolId: string, clientId: string }
```

### DynamoDB batch-write request (converter output)

```
{ "RequestItems": { "<table>": [ { "PutRequest": { "Item": { ... attr-value ... } } }, ... <= 25 ] } }
```

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system — essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

These properties cover the Lambda CRUD core, the balance and comment extensions, the DynamoDB JSON converter, and the frontend settings/auth logic — the parts that are pure functions over a large input space and are exercised against `Fake_DB` with no AWS access. Infrastructure template shape, Cognito/API Gateway behavior, and the bash scripts are verified by example, template, smoke, and integration tests instead (see Testing Strategy).

### Property 1: Response envelope on every response

*For any* entity and *any* request event (well-formed or malformed), the handler's response includes all CORS headers, and every response with status 400 or greater has `Content-Type: application/json` and a body of the form `{"message": <string>}`.

**Validates: Requirements 8.1, 15.1**

### Property 2: List returns every stored item under the list key

*For any* non-paginated entity and *any* table contents, `GET {basePath}` responds 200 with the entity's `listKey` holding an array whose item set equals the table's item set.

**Validates: Requirements 9.1**

### Property 3: Pagination completeness and bounds (employees)

*For any* employees table and *any* page size from 1 to 100, following `next_token` from the first page to the last returns every item exactly once (no duplicates, no omissions); every page holds at most `limit` items; `total_count` equals the table size on the first page; and `next_token` is present exactly when more items remain.

**Validates: Requirements 9.2, 9.3, 9.5, 9.6, 9.7**

### Property 4: Invalid list parameters are rejected

*For any* `limit` that is not an integer from 1 to 100, and *any* `next_token` that does not base64url-decode to a key object, `GET {basePath}` responds 400 with an Error_Body.

**Validates: Requirements 9.8**

### Property 5: Get missing item is 404

*For any* entity and *any* ID absent from the table, `GET {basePath}/{id}` responds 404 with an Error_Body.

**Validates: Requirements 9.10**

### Property 6: Create stores a well-formed item

*For any* valid create body (including bodies carrying extra fields and a client-supplied ID field), `POST {basePath}` responds 201 with the stored item, the ID field equals the entity's `idPrefix` followed by a server-generated value that ignores any client ID, `created_at` equals `updated_at` in ISO 8601 UTC, and time-off/tickets default `status` to `pending`/`open` when the body omits it.

**Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.6**

### Property 7: Create then read round-trip

*For any* valid create body, `POST` followed by `GET` of the returned ID returns an item equal to the `POST` response.

**Validates: Requirements 10.9**

### Property 8: Missing required fields are named

*For any* valid create body with a non-empty subset of required fields removed or blanked (empty or whitespace-only), `POST {basePath}` responds 400 with an Error_Body that names exactly that subset.

**Validates: Requirements 10.8**

### Property 9: Non-object bodies are rejected on create and update

*For any* request body that is not valid JSON or not a JSON object, `POST {basePath}` and `PUT {basePath}/{id}` respond 400 with an Error_Body.

**Validates: Requirements 10.7, 11.4**

### Property 10: Update merges and preserves identity

*For any* stored item and *any* JSON object body, `PUT {basePath}/{id}` responds 200 with an item equal to the stored item overlaid with the body fields, except that the ID field and `created_at` are unchanged and `updated_at` is set to the current time in ISO 8601 UTC.

**Validates: Requirements 11.1, 11.2**

### Property 11: Update is idempotent except for `updated_at`

*For any* stored item and *any* update body, applying the same `PUT` twice produces the same stored fields as applying it once, apart from `updated_at`.

**Validates: Requirements 11.5**

### Property 12: Update of a missing ID is a no-op 404

*For any* entity and *any* ID absent from the table, `PUT {basePath}/{id}` responds 404 with an Error_Body and leaves the table unchanged.

**Validates: Requirements 11.3**

### Property 13: Delete removes the item and is not found afterward

*For any* stored item, `DELETE {basePath}/{id}` responds 204 with an empty body, a following `GET` of that ID responds 404, and a second `DELETE` of that ID responds 404.

**Validates: Requirements 12.1, 12.2, 12.3**

### Property 14: Balance equals the reference computation

*For any* set of time-off items and *any* optional `employee_id` filter, `GET /time-off/balance` returns, per type, `allowance`, `used`, and `remaining = allowance - used`, where `used` matches a reference sum of inclusive day counts over approved items in scope, and the response echoes `employee_id` when filtered.

**Validates: Requirements 13.2, 13.3, 13.4, 13.5**

### Property 15: Non-approved items do not change the balance

*For any* set of time-off items, adding an item whose `status` is not `approved` leaves the balance response unchanged.

**Validates: Requirements 13.6**

### Property 16: Appending comments preserves history and length

*For any* existing ticket and *any* sequence of N valid comments, appending them increases `comments` length by exactly N, keeps all earlier comments in their original order, sets each new comment's `author` to the caller's `email` claim (or `unknown` when absent), and updates the ticket `updated_at`.

**Validates: Requirements 14.1, 14.2, 14.3, 14.6, 14.7**

### Property 17: Invalid comment is rejected

*For any* comment that is missing, not a string, or empty after trimming, `PATCH /tickets/{ticket_id}/comments` on an existing ticket responds 400 with an Error_Body and does not change the ticket.

**Validates: Requirements 14.4**

### Property 18: Unsupported method is 405

*For any* known entity path and *any* HTTP method the path does not support, the handler responds 405 with an Error_Body.

**Validates: Requirements 15.2**

### Property 19: Errors never leak tokens or stack traces

*For any* request carrying an arbitrary token in the `Authorization` header, and *any* internal failure, no response body and no log entry contains the token, the `Authorization` header value, or a stack trace.

**Validates: Requirements 15.4**

### Property 20: Converter batches cover all items at most 25 per request

*For any* list of 0 to 200 items in put mode and *any* list of keys in delete mode, the converter emits `batch-write-item` request documents whose concatenated requests equal the input in order, with at most 25 requests per document.

**Validates: Requirements 20.1, 20.2, 19.7**

### Property 21: Attribute-value conversion round-trips

*For any* plain JSON item built from strings, numbers, booleans, null, arrays, and nested objects, converting to DynamoDB attribute-value format and back produces an item equal to the original.

**Validates: Requirements 20.3, 20.4, 20.5**

### Property 22: `loadSettings` precedence

*For any* stored settings and *any* `APP_CONFIG`, `loadSettings` returns the stored settings when present; otherwise settings built from `APP_CONFIG` with an empty client secret when both `apiBaseUrl` and `clientId` are non-empty; otherwise null.

**Validates: Requirements 22.5, 22.6, 22.7**

### Property 23: `SECRET_HASH` presence tracks the client secret

*For any* settings, `InitiateAuth` requests for both `USER_PASSWORD_AUTH` and `REFRESH_TOKEN_AUTH` include the `SECRET_HASH` parameter exactly when the client secret is non-empty.

**Validates: Requirements 23.1, 23.2**

## Error Handling

- **Request validation.** `parseJsonObject` throws `HttpError(400)` for non-JSON or non-object bodies; the create path throws `HttpError(400)` naming missing/blank required fields; list-parameter validation throws `HttpError(400)` for bad `limit`/`next_token`. Each maps to `json(400, { message })`.
- **Not found.** `get`/`update`/`delete` of an absent ID yields `HttpError(404)`; conditional-write failures in the adapter are translated to 404 for update/delete.
- **Method not allowed.** A known path with an unsupported method yields `HttpError(405)`.
- **Unexpected errors.** The top-level wrapper catches anything not an `HttpError`, calls `logError` (message only — never the event, `Authorization` header, tokens, or stack), and returns `json(500, { message: 'Internal server error' })` (Requirement 15.3, 15.4).
- **CORS on errors.** Every response, including 4xx/5xx from handlers, carries CORS headers; API Gateway `DEFAULT_4XX`/`DEFAULT_5XX` gateway responses and the authorizer's 401 also carry them (Requirement 8.3, 8.4). A request without a valid token is rejected by the authorizer with 401 before reaching the function (Requirement 7.7).
- **Scripts.** `deploy-infra.sh` and `reset-data.sh` run under `set -euo pipefail`; each AWS step that fails stops the script, prints the failing step, and exits non-zero (Requirement 17.10). Missing stack/bucket during `Delete all` is reported and skipped, not fatal (Requirement 18.6). The converter prints to stderr and exits non-zero on bad input (Requirement 20.6). Shell tracing is disabled around the Default_User password (Requirement 26.4).

## Testing Strategy

The repository has no npm dependencies and runs tests with `node --test "tests/*.test.mjs"` on Node.js 20+. Backend tests live in `tests/backend-*.test.mjs` (Requirement 25.1) and run the handlers against an in-memory `Fake_DB` with no network and no AWS SDK installed (Requirement 25.2, 25.3).

### Property-based tests

PBT applies to the CRUD core, balance/comment logic, the converter, and the frontend settings/auth logic — all pure functions over a large input space. To stay dependency-free and consistent with the frontend repo, property tests use a small hand-rolled seeded PRNG and generators (random items per entity, malformed bodies, token strings, item lists for the converter, settings/APP_CONFIG combinations) rather than an external library such as fast-check.

- Each of Properties 1-23 is implemented by a single property-based test.
- Each test runs a minimum of 100 generated iterations.
- Each test is tagged with a comment in the form **Feature: hr-demo-backend, Property {number}: {property text}**.
- `Fake_DB` implements the same `db` interface as the DocumentClient adapter, including conditional create/update/delete and single-page `scan` with a `lastKey`, so pagination and not-found paths are exercised without AWS.

### Example and edge-case unit tests

- **Registry/schema agreement:** `required` lists equal the `api-schema.json` `POST` bodies (Requirement 10.1); registry routes equal the template routes (Requirement 25.6); registry paths/ID fields/list keys equal `js/entities.js` (Requirement 25.7).
- **Defaults and edge cases:** default `limit` of 50 with more than 50 items (Requirement 9.4); ticket-not-found on comment (Requirement 14.5); unexpected-error 500 via a `Fake_DB` that throws (Requirement 15.3); converter bad-input exit (Requirement 20.6).
- **Seed data:** every seed file satisfies Requirement 21 (5-10 items, prefixed unique IDs, required fields, linked `employee_id`, one `aws@cloud.vn` employee, at least one approved time-off item, fictional `example.com`/`cloud.vn` emails) — Requirement 25.4; allowance defined for every seed time-off type (Requirement 13.1).
- **Converter format:** output has the `batch-write-item` shape with at most 25 requests per document (Requirement 25.5).
- **Frontend regression:** existing tests pass with only import paths updated (Requirement 23.3); SDK-free import of entity modules (Requirement 25.3).

### Template, smoke, and static checks

- **Template structure (`backend-template` test):** parse `infra/cfn.yaml` and assert the user pool and app client settings (Requirements 2, 3), six functions/tables with `nodejs24.x`, on-demand billing, correct key, env vars, and outputs (Requirement 5), per-function IAM scoped to its own table ARN with exactly the six allowed actions and a 7-day log group (Requirement 6), every non-OPTIONS method using the Cognito authorizer with an OPTIONS mock per resource, and `DEFAULT_4XX`/`DEFAULT_5XX` gateway responses with CORS (Requirements 7, 8).
- **Static/security checks:** no client secret, AWS key, or session token anywhere in the repo (Requirement 26.1); the generated `js/config.js` exports only `APP_CONFIG` with the four keys, holding either all-empty values or values in the Requirement 22.4 formats, on both the committed copy and the working copy (Requirements 22.3, 22.4); the frontend sends only `GET` (Requirement 22.10); no new files at the repository root (Requirement 24.1); `api-schema.json` uses a placeholder server URL and defines `PUT`/`DELETE` on detail paths (Requirements 24.5, 24.6); scripts set `set -euo pipefail`, quote interpolated variables, and use no `jq` (Requirements 16.1, 16.7, 16.8).

### Integration tests (post-deploy, 1-3 examples)

Run against a real deployed stack, not in CI: 401 without a token and allow with a valid ID token (Requirements 7.7, 7.8, 8.4); default user is created once and idempotent on redeploy (Requirement 4); deploy seeds only when empty and `Delete all` removes everything (Requirements 17, 18); reset restores seed data and reports counts (Requirement 19).
