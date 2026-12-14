# Implementation Plan: HR Demo Backend

## Overview

The plan builds the backend in JavaScript (ES modules, `node:test`, no npm dependencies), following the design. Work starts with the frontend settings split so the existing Test_Suite stays green. Next comes the pure Lambda CRUD core, tested against `Fake_DB`. The DynamoDB adapter and the entity handlers (including the balance and comments routes) follow, then seed data and the converter, then `infra/cfn.yaml`, and finally the bash scripts and their wiring. Every new file goes under `infra/`, `js/`, or `tests/` (Requirement 24.1). Property tests use a hand-rolled seeded PRNG with at least 100 iterations, and each one carries the tag `Feature: hr-demo-backend, Property N: <text>`.

Layout note: the shared Lambda helpers go in `infra/lambda/lib/` (`http.mjs`, `crud.mjs`, `dynamo.mjs`). `infra/lambda/entities.mjs` and the six entity modules sit directly in `infra/lambda/`. Entity modules import the helpers with `./lib/...`.

## Tasks

- [x] 1. Split frontend settings and support an app client without a secret
  - [x] 1.1 Create `js/settings.js` and regenerate `js/config.js`
    - Move `SETTINGS_KEY`, `TOKEN_TYPE_KEY`, `normalizeBaseUrl`, `regionFromUrl`, `validateSettings`, `saveSettings`, `clearSettings`, and `loadSettings` from `js/config.js` into `js/settings.js` without changing their behavior
    - Extend `loadSettings(storage)` so it returns the stored settings when present. When nothing is stored and `APP_CONFIG.apiBaseUrl` and `APP_CONFIG.clientId` are both non-empty, it returns settings built from `APP_CONFIG` with `clientSecret: ''`. Otherwise it returns `null`
    - Make `clientSecret` optional in `validateSettings`
    - Replace the contents of `js/config.js` with `export const APP_CONFIG = { apiBaseUrl: '', region: '', userPoolId: '', clientId: '' };` and nothing else
    - _Requirements: 22.1, 22.3, 22.4, 22.5, 22.6, 22.7, 22.8, 26.2_

  - [x] 1.2 Update settings imports and label the client secret as optional
    - Import settings logic from `./settings.js` in `js/app.js` and `js/api.js`, and from `../settings.js` in `js/ui/settings-view.js`
    - Update `tests/api.test.mjs` and `tests/config.test.mjs` to import from `../js/settings.js`. Change only import paths, except where an existing assertion requires a client secret, which Requirement 22.8 now makes optional
    - Label the Client Secret field "(optional)" on the Settings screen in `js/ui/settings-view.js`
    - _Requirements: 22.2, 22.9, 23.3_

  - [x] 1.3 Make `SECRET_HASH` conditional in `js/auth.js`
    - In `signIn` and `renewSession`, add `SECRET_HASH` to `AuthParameters` only when `settings.clientSecret` is non-empty. Keep the `secretHash` helper and the non-empty path unchanged
    - _Requirements: 23.1, 23.2_

  - [x] 1.4 Write property test for `loadSettings` precedence in `tests/settings.test.mjs`
    - **Property 22: `loadSettings` precedence**
    - Generate stored-settings and `APP_CONFIG` combinations (empty and non-empty `apiBaseUrl`/`clientId`), using an in-memory storage and an injectable `APP_CONFIG`
    - **Validates: Requirements 22.5, 22.6, 22.7**

  - [x] 1.5 Write property test for `SECRET_HASH` presence in `tests/auth-secret.test.mjs`
    - **Property 23: `SECRET_HASH` presence tracks the client secret**
    - Stub `fetch`, generate settings with empty and non-empty secrets, and assert on the `InitiateAuth` body for `USER_PASSWORD_AUTH` and `REFRESH_TOKEN_AUTH`
    - **Validates: Requirements 23.1, 23.2**

- [x] 2. Checkpoint: frontend still green
  - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

- [x] 3. Build the Lambda registry, HTTP helpers, and pure CRUD core
  - [x] 3.1 Create `infra/lambda/entities.mjs` (Entity_Registry)
    - Export `ENTITIES` and `byKey` exactly as in the design: key, basePath, idField, listKey, idPrefix, required, and defaults (`status: 'pending'` for time-off, `status: 'open'` for tickets)
    - Take each `required` list from the matching `POST` request body in `api-schema.json`
    - _Requirements: 10.1, 10.5, 10.6_

  - [x] 3.2 Create `infra/lambda/lib/http.mjs`
    - Implement `CORS`, `json`, `error`, `noContent`, `parseJsonObject`, `HttpError`, `callerEmail`, and `logError` per the design
    - `json` always sets `Content-Type: application/json` and the CORS headers. `noContent` returns 204 with an empty body and the CORS headers
    - `callerEmail` reads `event.requestContext.authorizer.claims.email` and falls back to `'unknown'`
    - `logError` logs `err.message` only. It never logs the event, headers, tokens, or `err.stack`
    - _Requirements: 8.1, 10.7, 11.4, 14.2, 14.3, 15.1, 15.4_

  - [x] 3.3 Create test helpers `tests/helpers/fake-db.mjs` and `tests/helpers/prng.mjs`
    - `Fake_DB` implements the design's `db` interface: `get`, `put`, conditional `create`/`update`/`delete` (throwing the same `HttpError(404)` the adapter raises), `scan({ limit, startKey })` returning one page plus `lastKey`, and `count`. Add an option that makes every call throw, for 500-path tests
    - `prng.mjs` provides a seeded PRNG, a `forAll(gen, fn, { runs = 100, seed })` runner that reports the seed and the failing input, and generators for strings, whitespace-only strings, JSON values, per-entity valid bodies, malformed bodies, tokens, and HTTP methods
    - The files live under `tests/helpers/` and do not match `*.test.mjs`, so the runner does not execute them as tests
    - _Requirements: 25.2_

  - [x] 3.4 Create `infra/lambda/lib/crud.mjs` with `createCrudHandler(entityConfig, db, opts)`
    - Route on `event.httpMethod` and `event.resource` using the design's routing table. Accept `opts.now()`, `opts.newId()`, and `opts.extraRoutes` so time-off and tickets can add routes before the 405 fallthrough
    - List: for employees, return a page of `limit` items (default 50; 400 unless `limit` is an integer from 1 to 100), `total_count` from `db.count()`, and `next_token` as base64url JSON of `lastKey` only when more items remain. A `next_token` that does not decode to an object returns 400. Other entities return the whole table under `listKey`
    - Get: return 200 with the item, or 404
    - Create: parse the body as an object, report 400 naming each missing or blank (empty or whitespace-only) required field, set the ID to `idPrefix + newId()` while ignoring any client ID, set `created_at` = `updated_at` = `now()` in ISO 8601 UTC, apply entity defaults when absent, then `db.create` and return 201
    - Update: parse the body as an object, merge it into the stored item while keeping the ID field and `created_at`, set `updated_at`, and return 200. A missing ID returns 404 and leaves the table unchanged
    - Delete: return 204 with an empty body, or 404
    - Return 405 for an unsupported method on a known path. Map `HttpError` to its status. Map any other error to `logError` plus a generic 500 Error_Body
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5, 9.6, 9.8, 9.9, 9.10, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8, 11.1, 11.2, 11.3, 11.4, 12.1, 12.2, 12.3, 15.1, 15.2, 15.3, 15.4_

  - [x] 3.5 Write registry unit tests in `tests/backend-registry.test.mjs`
    - Assert that each entity's `required` list equals the `POST` request body `required` list in `api-schema.json`
    - Assert that entity paths, ID fields, and list keys equal the values in `js/entities.js`
    - _Requirements: 10.1, 25.7_

  - [x] 3.6 Write property test for the response envelope in `tests/backend-crud-errors.test.mjs`
    - **Property 1: Response envelope on every response**
    - **Validates: Requirements 8.1, 15.1**

  - [x] 3.7 Write property test for list contents in `tests/backend-crud-list.test.mjs`
    - **Property 2: List returns every stored item under the list key**
    - **Validates: Requirements 9.1**

  - [x] 3.8 Write property test for employees pagination in `tests/backend-crud-list.test.mjs`
    - **Property 3: Pagination completeness and bounds (employees)**
    - **Validates: Requirements 9.2, 9.3, 9.5, 9.6, 9.7**

  - [x] 3.9 Write property test for invalid list parameters in `tests/backend-crud-list.test.mjs`
    - **Property 4: Invalid list parameters are rejected**
    - **Validates: Requirements 9.8**

  - [x] 3.10 Write property test for get of a missing item in `tests/backend-crud-list.test.mjs`
    - **Property 5: Get missing item is 404**
    - **Validates: Requirements 9.10**

  - [x] 3.11 Write unit test for the default page size in `tests/backend-crud-list.test.mjs`
    - Seed more than 50 employees, call `GET /employees` without `limit`, and assert 50 items plus a `next_token`
    - _Requirements: 9.4_

  - [x] 3.12 Write property test for create in `tests/backend-crud-create.test.mjs`
    - **Property 6: Create stores a well-formed item**
    - **Validates: Requirements 10.2, 10.3, 10.4, 10.5, 10.6**

  - [x] 3.13 Write property test for the create/read round-trip in `tests/backend-crud-create.test.mjs`
    - **Property 7: Create then read round-trip**
    - **Validates: Requirements 10.9**

  - [x] 3.14 Write property test for missing required fields in `tests/backend-crud-create.test.mjs`
    - **Property 8: Missing required fields are named**
    - **Validates: Requirements 10.8**

  - [x] 3.15 Write property test for non-object bodies in `tests/backend-crud-create.test.mjs`
    - **Property 9: Non-object bodies are rejected on create and update**
    - **Validates: Requirements 10.7, 11.4**

  - [x] 3.16 Write property test for update merge in `tests/backend-crud-update.test.mjs`
    - **Property 10: Update merges and preserves identity**
    - **Validates: Requirements 11.1, 11.2**

  - [x] 3.17 Write property test for update idempotence in `tests/backend-crud-update.test.mjs`
    - **Property 11: Update is idempotent except for `updated_at`**
    - **Validates: Requirements 11.5**

  - [x] 3.18 Write property test for update of a missing ID in `tests/backend-crud-update.test.mjs`
    - **Property 12: Update of a missing ID is a no-op 404**
    - **Validates: Requirements 11.3**

  - [x] 3.19 Write property test for delete in `tests/backend-crud-delete.test.mjs`
    - **Property 13: Delete removes the item and is not found afterward**
    - **Validates: Requirements 12.1, 12.2, 12.3**

  - [x] 3.20 Write property test for unsupported methods in `tests/backend-crud-errors.test.mjs`
    - **Property 18: Unsupported method is 405**
    - **Validates: Requirements 15.2**

  - [x] 3.21 Write property test for no token or stack leakage in `tests/backend-crud-errors.test.mjs`
    - **Property 19: Errors never leak tokens or stack traces**
    - Capture `console.error`/`console.log` output during each run and check it together with the response bodies
    - **Validates: Requirements 15.4**

  - [x] 3.22 Write unit test for unexpected errors in `tests/backend-crud-errors.test.mjs`
    - Use a throwing `Fake_DB` and assert a 500 response with a generic Error_Body, CORS headers, and a log entry
    - _Requirements: 15.3_

- [x] 4. Add the DynamoDB adapter and the entity handlers
  - [x] 4.1 Create `infra/lambda/lib/dynamo.mjs`
    - Implement `dynamoDb(tableName, idField)` returning the `db` interface. Load `@aws-sdk/client-dynamodb` and `@aws-sdk/lib-dynamodb` with dynamic `import()` on the first call only, and cache the DocumentClient
    - `create` uses `attribute_not_exists(<idField>)`. `update` and `delete` use `attribute_exists(<idField>)`. Translate `ConditionalCheckFailedException` into `HttpError(404)` for update and delete, and into a retry with a fresh ID for create
    - `scan` maps `limit`/`startKey` to `Limit`/`ExclusiveStartKey` and returns `{ items, lastKey }`. `count` uses a `Select: 'COUNT'` scan that follows every page
    - _Requirements: 5.4, 11.3, 12.2, 25.3_

  - [x] 4.2 Create the plain entity modules `infra/lambda/employees.mjs`, `job-listings.mjs`, `emails.mjs`, and `calendar.mjs`
    - Each exports `createHandler(db, opts)` for tests and an `async handler(event)` that lazily builds `createCrudHandler(byKey(ENTITY_KEY), dynamoDb(process.env.TABLE_NAME, idField))` on the first call, so that importing the module touches neither the SDK nor the environment
    - _Requirements: 5.2, 5.4, 25.3_

  - [x] 4.3 Create `infra/lambda/time-off.mjs` with the balance route
    - Define `YEARLY_ALLOWANCE` for every time-off type used in the seed data (for example `annual`, `sick`, `personal`). Task 6.3 checks that every seed type has an allowance
    - Add `GET /time-off/balance` as an extra route. It scans all items, filters by the optional `employee_id` query parameter, sums the inclusive calendar days from `start_date` to `end_date` for `status === 'approved'` items only, and returns `{ <type>: { allowance, used, remaining } }`, adding `employee_id` to the response when filtered
    - Export `createHandler(db, opts)` and `handler` with the same pattern as task 4.2
    - _Requirements: 13.1, 13.2, 13.3, 13.4, 13.5_

  - [x] 4.4 Create `infra/lambda/tickets.mjs` with the comments route
    - Add `PATCH /tickets/{ticket_id}/comments` as an extra route. It parses the body as an object, rejects a `comment` that is missing, not a string, or empty after trimming with 400, returns 404 for an unknown ticket, and appends `{ comment, author: callerEmail(event), created_at: now() }` to `comments` (starting from `[]`). It also sets `updated_at` and returns 200 with the ticket
    - Export `createHandler(db, opts)` and `handler` with the same pattern as task 4.2
    - _Requirements: 14.1, 14.2, 14.3, 14.4, 14.5, 14.6_

  - [x] 4.5 Write property test for the balance computation in `tests/backend-balance.test.mjs`
    - **Property 14: Balance equals the reference computation**
    - Compare the handler output with an independent reference day-count function over generated items and an optional `employee_id` filter
    - **Validates: Requirements 13.2, 13.3, 13.4, 13.5**

  - [x] 4.6 Write property test for non-approved items in `tests/backend-balance.test.mjs`
    - **Property 15: Non-approved items do not change the balance**
    - **Validates: Requirements 13.6**

  - [x] 4.7 Write property test for comment appending in `tests/backend-comments.test.mjs`
    - **Property 16: Appending comments preserves history and length**
    - Generate events with and without an `email` claim
    - **Validates: Requirements 14.1, 14.2, 14.3, 14.6, 14.7**

  - [x] 4.8 Write property test for invalid comments in `tests/backend-comments.test.mjs`
    - **Property 17: Invalid comment is rejected**
    - **Validates: Requirements 14.4**

  - [x] 4.9 Write unit test for a comment on a missing ticket in `tests/backend-comments.test.mjs`
    - _Requirements: 14.5_

  - [x] 4.10 Write SDK-free import unit test in `tests/backend-import.test.mjs`
    - Import all six entity modules in a Node process without `@aws-sdk/*` installed and without `TABLE_NAME`, and assert that each exports `handler` and `createHandler`
    - _Requirements: 25.3_

- [x] 5. Checkpoint: backend handlers green
  - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

- [x] 6. Add seed data and the DynamoDB JSON converter
  - [x] 6.1 Create the seed files `infra/seed/employees.json`, `job-listings.json`, `time-off.json`, `tickets.json`, `emails.json`, and `calendar.json`
    - Each file holds a JSON array of 5 to 10 items. Every item has a unique prefixed ID, every required create field, `created_at`, and `updated_at`
    - Every time-off and ticket item has an `employee_id` that exists in `employees.json`. Exactly one employee has `email` `aws@cloud.vn`. At least one time-off item is `approved`. Use only fictional names and `example.com`/`cloud.vn` addresses
    - Use only time-off types that have an allowance in `time-off.mjs`
    - _Requirements: 13.1, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6_

  - [x] 6.2 Create `infra/scripts/ddb-json.mjs` (DDB_Converter)
    - Export `toAttr`, `fromAttr`, `chunk`, `putRequests`, and `deleteRequests`. Arrays map to `L` and objects to `M`. Numbers map to `N` (as a string) and convert back to a number
    - CLI `put <seed-file> <table>` and `delete <scan-output> <table> <key-name>` print one `batch-write-item` request document per line, each with at most 25 entries
    - A missing file, invalid JSON, or wrong arguments print a message to stderr and exit non-zero. Run the CLI only when the module is the entry point, so tests can import it
    - _Requirements: 19.7, 20.1, 20.2, 20.3, 20.4, 20.6_

  - [x] 6.3 Write seed data unit tests in `tests/backend-seed.test.mjs`
    - Check every rule in Requirement 21 against the registry, and check that every seed time-off type has a `YEARLY_ALLOWANCE` entry
    - _Requirements: 13.1, 21.1, 21.2, 21.3, 21.4, 21.5, 21.6, 25.4_

  - [x] 6.4 Write property test for converter batching in `tests/backend-ddb-json.test.mjs`
    - **Property 20: Converter batches cover all items at most 25 per request**
    - **Validates: Requirements 19.7, 20.1, 20.2**

  - [x] 6.5 Write property test for the attribute-value round-trip in `tests/backend-ddb-json.test.mjs`
    - **Property 21: Attribute-value conversion round-trips**
    - **Validates: Requirements 20.3, 20.4, 20.5**

  - [x] 6.6 Write converter CLI unit tests in `tests/backend-ddb-json.test.mjs`
    - Spawn `node infra/scripts/ddb-json.mjs` with a seed file and assert the `RequestItems` shape with at most 25 requests per document. Spawn it with a missing file and with invalid JSON and assert stderr output plus a non-zero exit
    - _Requirements: 20.6, 25.5_

- [x] 7. Write the CloudFormation template
  - [x] 7.1 Create `infra/cfn.yaml` with Cognito, tables, functions, IAM, and logs
    - Write intrinsics in long form (`Ref:`, `Fn::GetAtt:`, `Fn::Sub:`) with no `!` short tags, so the dependency-free test parser in task 7.3 can read the file
    - User_Pool: email as username, admin-only user creation, password policy (minimum 8 characters; uppercase, lowercase, and numbers required; symbols not required)
    - App_Client: `GenerateSecret: false`, explicit auth flows exactly `ALLOW_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`, token revocation enabled, `PreventUserExistenceErrors: ENABLED`
    - Six tables named `${AWS::StackName}-<entity>` with `PAY_PER_REQUEST` billing and one string hash key equal to the ID field
    - Six `nodejs24.x` functions with `Code: lambda/`, `Handler: <entity>.handler`, and environment variables `TABLE_NAME` and `ENTITY_KEY`
    - One role per function allowing only `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Scan`, and `DescribeTable` on its own table ARN, plus `logs:CreateLogStream`/`logs:PutLogEvents` on its own log group. One log group per function with a 7-day retention
    - Outputs for the User_Pool ID, the App_Client ID, and each table name
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 3.5, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 6.1, 6.2, 6.3, 6.4, 6.5_

  - [x] 7.2 Add the REST API to `infra/cfn.yaml`
    - Resources and methods for every route in the registry, including `GET /time-off/balance` and `PATCH /tickets/{ticket_id}/comments`. Each non-`OPTIONS` method uses `AWS_PROXY` integration to its entity function and a `COGNITO_USER_POOLS` authorizer on `method.request.header.Authorization`
    - Add one `AWS::Lambda::Permission` per function, scoped to the API's execute ARN
    - An `OPTIONS` MOCK method on every resource with no authorizer and a 200 response carrying the CORS headers. Add `DEFAULT_4XX` and `DEFAULT_5XX` gateway responses with the CORS headers
    - Add a Deployment that depends on all methods, a `prod` stage, and an output with the invoke URL ending in `/prod/`. Add an API ID output for the script's `create-deployment` call
    - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 7.7, 7.8, 8.2, 8.3, 8.4_

  - [x] 7.3 Write template structure tests in `tests/backend-template.test.mjs`
    - Create `tests/helpers/cfn-yaml.mjs`, a minimal parser for the YAML subset used by `infra/cfn.yaml` (block maps, block sequences, scalars, quoted strings). It fails loudly on unsupported syntax
    - Assert the Cognito settings, the six functions and tables, runtime, billing, keys, environment variables, IAM actions and resource scoping, log retention, the authorizer on every non-`OPTIONS` method, an `OPTIONS` mock per resource, gateway responses with CORS, the `prod` stage, and the outputs
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 3.1, 3.2, 3.3, 3.4, 3.5, 5.1, 5.2, 5.3, 5.4, 5.5, 6.1, 6.2, 6.3, 6.4, 6.5, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.2, 8.3_

  - [x] 7.4 Write the route consistency test in `tests/backend-template-routes.test.mjs`
    - Using `tests/helpers/cfn-yaml.mjs`, rebuild each method's full path and HTTP method from the template and assert that the set of non-`OPTIONS` routes equals the routes derived from the Entity_Registry plus the two extra routes
    - _Requirements: 25.6_

- [x] 8. Checkpoint: template and data green
  - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

- [x] 9. Write the deploy and reset scripts
  - [x] 9.1 Create `infra/lib/aws-helpers.sh`
    - `resolve_names`: `STACK_NAME` defaults to `vietvn-demo-hr-api` and `AWS_REGION` defaults to `ap-southeast-1`. Export `AWS_REGION` so the AWS CLI uses it
    - `require_prefix`: when the stack name does not start with `vietvn-demo-`, print an error naming the prefix and exit non-zero
    - `check_tools`: require AWS CLI v2 (parsed from `aws --version`) and Node.js 20 or later, and name the missing tool on failure
    - `check_identity`: run `aws sts get-caller-identity --query Account --output text`, print the account, region, and stack, and print a credentials message on failure
    - `stack_output <key>`: read one output with `--query`/`--output text`
    - `run_step <name> <cmd...>`: run the command and, on failure, print the step name and exit non-zero
    - Use no `jq` and quote every variable
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 16.2, 16.3, 16.4, 16.7, 16.8, 17.10_

  - [x] 9.2 Create `infra/lib/seed-lib.sh`
    - `table_is_empty <table>`: run a scan with `--select COUNT` and `--max-items 1`
    - `clear_table <table> <key>`: scan the keys with a projection expression, pipe the result through `ddb-json.mjs delete`, and send each document with `batch-write-item`
    - `load_seed <entity> <table>`: pipe the seed file through `ddb-json.mjs put` and send each document with `batch-write-item`
    - `batch_write <doc>`: resend `UnprocessedItems` (extracted with Node) with an increasing delay, up to 5 attempts, and exit non-zero if items remain
    - `print_counts`: print the item count of each table
    - _Requirements: 19.5, 19.6, 19.7, 19.8, 19.9, 19.10_

  - [x] 9.3 Create `infra/deploy-infra.sh` with the pre-checks, the menu, and the Deploy action
    - Use `#!/usr/bin/env bash` and `set -euo pipefail`. Source both lib files relative to the script directory. Run `resolve_names`, `require_prefix`, `check_tools`, and `check_identity`
    - Show the menu `1) Deploy (create or update)` and `2) Delete all stack`. Any value other than 1 or 2 prints an error and exits non-zero. Task 11.2 adds the option 2 branch
    - Deploy: create the artifact bucket `${STACK_NAME}-artifacts-${ACCOUNT_ID}-${AWS_REGION}` when absent, handling `LocationConstraint` and blocking all public access with SSE-S3 default encryption. Then run `cloudformation package` into it, then `cloudformation deploy` with `--capabilities CAPABILITY_IAM --no-fail-on-empty-changeset`, then `apigateway create-deployment --stage-name prod`. Each step runs through `run_step`
    - Read the outputs. Run `admin-get-user`, and when the user is absent run `admin-create-user` for `aws@cloud.vn` with `--message-action SUPPRESS` and `email_verified=true`. Then run `admin-set-user-password --permanent` with tracing disabled (`set +x`) around the password handling
    - Write `js/config.js` through Node with only `apiBaseUrl`, `region`, `userPoolId`, and `clientId`
    - Print a final summary with the API URL, the username, the password, the local run command, and `infra/reset-data.sh`. This summary is the only place the password is printed
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 16.1, 16.5, 16.6, 16.8, 17.1, 17.2, 17.3, 17.4, 17.5, 17.6, 17.9, 17.10, 26.2, 26.3, 26.4_

  - [x] 9.4 Create `infra/reset-data.sh`
    - Use `set -euo pipefail` and source both lib files. Apply the same name, region, and prefix rules as the deploy script
    - Read all six table outputs. When the stack or any output is missing, print an error and exit non-zero before changing data
    - Without `--yes`, prompt for confirmation and exit without changes unless the user confirms
    - For each entity, run `clear_table` and then `load_seed`. Finish with `print_counts`
    - _Requirements: 1.6, 19.1, 19.2, 19.3, 19.4, 19.5, 19.6, 19.9_

  - [x] 9.5 Write script static tests in `tests/backend-scripts.test.mjs`
    - For `deploy-infra.sh`, `reset-data.sh`, and `infra/lib/*.sh`, assert `set -euo pipefail` in the entry scripts, no `jq` usage, the exact menu text, the `vietvn-demo-` prefix check, the defaults `vietvn-demo-hr-api` and `ap-southeast-1`, `set +x` around the password, `--permanent`, `CAPABILITY_IAM`, `--no-fail-on-empty-changeset`, and `create-deployment`
    - Run `bash -n` on each script when `bash` is available
    - _Requirements: 1.1, 1.3, 1.4, 16.1, 16.5, 16.7, 16.8, 17.3, 17.4, 26.4_

- [x] 10. Checkpoint: scripts in place
  - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

- [x] 11. Wire seeding and Delete all, then update the docs and the schema
  - [x] 11.1 Add first-deploy seeding to `infra/deploy-infra.sh`
    - After `js/config.js` is written, call `load_seed` for every entity when `table_is_empty` is true for all six tables. Otherwise print that the existing data was kept. Reuse `seed-lib.sh` and do not duplicate the seeding logic
    - _Requirements: 17.7, 17.8, 19.10_

  - [x] 11.2 Add the Delete all action to `infra/deploy-infra.sh`
    - Ask the user to type the stack name. On a mismatch, print that deletion was cancelled and exit without changes
    - Run `delete-stack` and `wait stack-delete-complete`. Empty every object version and delete marker in the artifact bucket (listing them with `--query` and deleting through Node-built batches), then delete the bucket
    - When the stack or the bucket is missing, print "not found" and continue. Finally, rewrite `js/config.js` with four empty strings
    - _Requirements: 18.1, 18.2, 18.3, 18.4, 18.5, 18.6_

  - [x] 11.3 Update `README.md` with a backend section
    - Describe the stack resources, the region `ap-southeast-1`, the `vietvn-demo-` prefix and the `STACK_NAME`/`AWS_REGION` overrides, the deploy menu, and `infra/reset-data.sh [--yes]`
    - Add `curl` examples for list, get, create, update, and delete, using `<API_URL>` and `<ID_TOKEN>` placeholders
    - State that the App_Client has no client secret and that `DemoPassword123` is a demo password
    - _Requirements: 24.2, 24.3, 24.4_

  - [x] 11.4 Update `api-schema.json`
    - Replace the server URL with a placeholder such as `https://{api_id}.execute-api.ap-southeast-1.amazonaws.com/prod`. Add `PUT` (JSON object body) and `DELETE` (204) to each entity detail path. Keep the existing `POST` `required` lists unchanged so the test from task 3.5 still holds
    - _Requirements: 24.5, 24.6_

  - [x] 11.5 Write repository static tests in `tests/backend-repo.test.mjs`
    - No client-secret value, AWS access key pattern (`AKIA`/`ASIA` followed by 16 characters), or session token anywhere in the tracked files
    - `js/config.js` exports exactly the four keys. Values are asserted empty on the committed copy (`git show HEAD:js/config.js`, skipped when git is unavailable), so a local post-deploy config does not fail the suite
    - The frontend sends only `GET`
    - Root files match an allowlist of the files present before this feature
    - `api-schema.json` has a placeholder server URL and `PUT`/`DELETE` on every detail path
    - _Requirements: 22.3, 22.4, 22.10, 24.1, 24.5, 24.6, 26.1, 26.2_

  - [x] 11.6 Extend `tests/backend-scripts.test.mjs` for seeding and Delete all
    - Assert that the deploy script sources `seed-lib.sh` for seeding, has the stack-name confirmation prompt, calls `delete-stack` and the wait, deletes object versions, and rewrites `js/config.js` with empty values
    - _Requirements: 17.7, 18.1, 18.3, 18.4, 18.5, 19.10_

- [x] 12. Final checkpoint
  - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

- [x] 13. Allow committed deploy values in js/config.js
  - [x] 13.1 Update `tests/backend-repo.test.mjs` to accept committed deploy values
    - Add one validator that accepts `APP_CONFIG` with exactly the four keys when the values are either all empty strings or all in the expected formats: `apiBaseUrl` as `https://<api-id>.execute-api.<region>.amazonaws.com/prod/`, `region` as an AWS region code, `userPoolId` as `<region>_<id>`, and `clientId` as an alphanumeric string
    - Use the validator for the committed-copy check (`git show HEAD:js/config.js`) and for the working-copy check
    - Keep skipping the committed-copy check when HEAD predates `APP_CONFIG` or git is unavailable
    - _Requirements: 22.3, 22.4, 26.1, 26.2_

  - [x] 13.2 Update `README.md` for the committed `js/config.js`
    - Remove or replace the text that says the committed copy should hold empty values
    - State that the deploy script fills `js/config.js`, that the user commits the file after deploying so Amplify Git deploys get the values, that the values are public IDs only, and that Delete all resets them to empty strings
    - Keep `amplify.yml` described as the kept build spec
    - _Requirements: 24.2, 24.4_

  - [x] 13.3 Checkpoint: committed config values
    - Run `node --test "tests/*.test.mjs"` and ensure all tests pass. Ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP. Task 7.3 creates `tests/helpers/cfn-yaml.mjs`, which task 7.4 also uses.
- Each property test task maps to exactly one design property (1 to 23) and runs at least 100 seeded iterations.
- The post-deploy integration checks in the design (401 without a token, an idempotent default user, seeding only when empty, Delete all cleanup, and reset counts) need a live AWS stack. They are left out of this plan because they cannot run under `node --test` without AWS access.
- Design decision: the generated `js/config.js` is committed, not git-ignored. The committed copy holds either four empty strings or the deployed public values in the Requirement 22.4 formats, never a secret or credentials. Task 13 updates the repository test and the README for this. `amplify.yml` stays at the root unchanged.
- No task adds a file at the repository root. New files go under `infra/`, `js/`, and `tests/` only.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1", "1.3"] },
    { "id": 1, "tasks": ["1.2"] },
    { "id": 2, "tasks": ["1.4", "1.5"] },
    { "id": 3, "tasks": ["2"] },
    { "id": 4, "tasks": ["3.1", "3.2", "3.3"] },
    { "id": 5, "tasks": ["3.4", "3.5"] },
    { "id": 6, "tasks": ["3.6", "3.7", "3.12", "3.16", "3.19"] },
    { "id": 7, "tasks": ["3.8", "3.13", "3.17", "3.20"] },
    { "id": 8, "tasks": ["3.9", "3.14", "3.18", "3.21"] },
    { "id": 9, "tasks": ["3.10", "3.15", "3.22"] },
    { "id": 10, "tasks": ["3.11"] },
    { "id": 11, "tasks": ["4.1"] },
    { "id": 12, "tasks": ["4.2", "4.3", "4.4"] },
    { "id": 13, "tasks": ["4.5", "4.7", "4.10"] },
    { "id": 14, "tasks": ["4.6", "4.8"] },
    { "id": 15, "tasks": ["4.9"] },
    { "id": 16, "tasks": ["5"] },
    { "id": 17, "tasks": ["6.1", "6.2"] },
    { "id": 18, "tasks": ["6.3", "6.4"] },
    { "id": 19, "tasks": ["6.5"] },
    { "id": 20, "tasks": ["6.6"] },
    { "id": 21, "tasks": ["7.1"] },
    { "id": 22, "tasks": ["7.2"] },
    { "id": 23, "tasks": ["7.3"] },
    { "id": 24, "tasks": ["7.4"] },
    { "id": 25, "tasks": ["8"] },
    { "id": 26, "tasks": ["9.1", "9.2"] },
    { "id": 27, "tasks": ["9.3", "9.4"] },
    { "id": 28, "tasks": ["9.5"] },
    { "id": 29, "tasks": ["10"] },
    { "id": 30, "tasks": ["11.1", "11.3", "11.4"] },
    { "id": 31, "tasks": ["11.2", "11.5"] },
    { "id": 32, "tasks": ["11.6"] },
    { "id": 33, "tasks": ["12"] },
    { "id": 34, "tasks": ["13.1", "13.2"] },
    { "id": 35, "tasks": ["13.3"] }
  ]
}
```
