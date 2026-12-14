# Requirements Document

## Introduction

HR Demo Backend is a self-hosted backend for the existing read-only HR Viewer frontend (spec `hr-viewer-frontend`). The backend replaces the external Workshop HR System API with a stack the team owns, in the Singapore region (`ap-southeast-1`). The backend uses Amazon API Gateway (REST API), AWS Lambda (Node.js 24), Amazon DynamoDB, and an Amazon Cognito user pool. One AWS CloudFormation template defines the backend. An interactive bash script deploys or deletes the stack, and a second script resets the demo data.

The feature also makes small changes to the frontend so that the App opens directly on the Sign-in screen after a deploy, using public connection values that the Deploy_Script writes into `js/config.js`. The frontend stays read-only and uses only `GET` requests.

### Scope

- **In scope:** `infra/cfn.yaml`, Lambda code in `infra/lambda/`, seed data in `infra/seed/`, `infra/deploy-infra.sh`, `infra/reset-data.sh`, `infra/scripts/ddb-json.mjs`, frontend changes in `js/` (settings split, generated config, optional client secret), backend tests in `tests/backend-*.test.mjs`, README and `api-schema.json` updates.
- **Out of scope:** write operations in the frontend, custom domains, WAF, multiple environments, Cognito hosted UI, MFA, self sign-up, and CI/CD pipelines.

### Entities

| Entity key | API path | ID field | List key | Notes |
|---|---|---|---|---|
| employees | `/employees` | `employee_id` | `employees` | Paginated with `limit` and `next_token`; returns `total_count` |
| job-listings | `/job-listings` | `job_id` | `job_listings` | |
| time-off | `/time-off` | `request_id` | `requests` | Extra route `GET /time-off/balance` |
| tickets | `/tickets` | `ticket_id` | `tickets` | Extra route `PATCH /tickets/{ticket_id}/comments` |
| emails | `/emails` | `message_id` | `emails` | |
| calendar | `/calendar/events` | `event_id` | `events` | |

### Security summary

- No Cognito client secret exists anywhere: the App_Client has no secret, and no secret is stored in code, config, or scripts.
- No credentials are committed. The generated `js/config.js` contains public values only (API URL, region, user pool ID, client ID). The repository commits `js/config.js` with either empty values or the deployed public values, so a Git-connected Amplify build serves a working App.
- The default user's password appears only in the final summary that the Deploy_Script prints to the terminal.
- Each Entity_Function has an IAM role that can access only its own Entity_Table.

## Glossary

- **Backend_Stack**: The CloudFormation stack created from `infra/cfn.yaml`. Its name starts with `vietvn-demo-`.
- **Infra_Template**: The CloudFormation template file `infra/cfn.yaml`.
- **HR_API**: The API Gateway REST API defined in the Infra_Template, deployed to the `prod` stage.
- **Authorizer**: The API Gateway Cognito user pool authorizer that validates the `Authorization` header on HR_API methods.
- **User_Pool**: The Cognito user pool defined in the Infra_Template.
- **App_Client**: The Cognito user pool app client defined in the Infra_Template, used by the App.
- **Default_User**: The Cognito user `aws@cloud.vn` with password `DemoPassword123`, created by the Deploy_Script.
- **Entity**: One of the six resource collections listed in the Entities table.
- **Entity_Function**: The Lambda function that serves all routes of one Entity. There are six.
- **Entity_Table**: The DynamoDB table that stores the items of one Entity. There are six. The partition key is the Entity's ID field.
- **Entity_Registry**: The backend module in `infra/lambda/` that lists each Entity's key, path, ID field, list key, ID prefix, and required create fields.
- **Item**: One record stored in an Entity_Table.
- **ID_Prefix**: The fixed text that starts every generated ID of an Entity (for example `EMP-` for employees).
- **Balance_Endpoint**: The route `GET /time-off/balance`.
- **Comments_Endpoint**: The route `PATCH /tickets/{ticket_id}/comments`.
- **Yearly_Allowance**: The fixed number of days per time-off type per year, defined in the time-off Entity_Function code.
- **Error_Body**: A JSON response body of the form `{"message": "<text>"}`.
- **CORS_Headers**: The response headers `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Headers` (including `Authorization` and `Content-Type`), and `Access-Control-Allow-Methods: GET,POST,PUT,PATCH,DELETE,OPTIONS`.
- **Artifact_Bucket**: The S3 bucket that holds packaged Lambda code. The Deploy_Script creates it outside the Backend_Stack.
- **Deploy_Script**: The interactive bash script `infra/deploy-infra.sh`.
- **Reset_Script**: The bash script `infra/reset-data.sh`.
- **DDB_Converter**: The Node.js helper `infra/scripts/ddb-json.mjs` that converts seed files and scan output into DynamoDB batch-write request JSON.
- **Seed_Data**: The JSON files `infra/seed/<entity>.json`, one per Entity.
- **App**: The HR Viewer static frontend at the repository root.
- **Settings_Module**: The frontend module `js/settings.js`, which holds the settings validation and storage logic currently in `js/config.js`.
- **Config_Module**: The frontend module `js/config.js`, generated by the Deploy_Script and committed to the repository, which exports `APP_CONFIG`.
- **APP_CONFIG**: The object `{apiBaseUrl, region, userPoolId, clientId}` exported by the Config_Module.
- **Auth_Module**: The frontend module `js/auth.js`.
- **Test_Suite**: The Node.js tests run with `node --test "tests/*.test.mjs"` on Node.js 20 or later.
- **Fake_DB**: An in-memory test double that replaces DynamoDB in backend tests.

## Requirements

### Requirement 1: Stack naming and region

**User Story:** As the stack owner, I want every stack to use a fixed name prefix and the Singapore region by default, so that I can find and clean up my resources in a shared account.

#### Acceptance Criteria

1. THE Deploy_Script SHALL use `vietvn-demo-hr-api` as the Backend_Stack name when the `STACK_NAME` environment variable is not set.
2. WHERE the `STACK_NAME` environment variable is set, THE Deploy_Script SHALL use the value of `STACK_NAME` as the Backend_Stack name.
3. IF the Backend_Stack name does not start with `vietvn-demo-`, THEN THE Deploy_Script SHALL print an error naming the required prefix and exit with a non-zero status before calling any AWS API that changes resources.
4. THE Deploy_Script SHALL use `ap-southeast-1` as the AWS region when no region is set through the `AWS_REGION` environment variable.
5. WHERE the `AWS_REGION` environment variable is set, THE Deploy_Script SHALL use the value of `AWS_REGION` as the AWS region.
6. THE Reset_Script SHALL apply the same Backend_Stack name and region rules as the Deploy_Script (criteria 1 to 5).

### Requirement 2: Cognito user pool

**User Story:** As the stack owner, I want a user pool where only administrators create users and users sign in with their email, so that the demo has controlled access.

#### Acceptance Criteria

1. THE Infra_Template SHALL define the User_Pool with email as the username attribute.
2. THE Infra_Template SHALL configure the User_Pool to allow user creation by administrators only.
3. THE Infra_Template SHALL configure the User_Pool password policy with a minimum length of 8, required uppercase letters, required lowercase letters, required numbers, and symbols not required.
4. THE Infra_Template SHALL output the User_Pool ID as a Backend_Stack output.

### Requirement 3: Cognito app client

**User Story:** As a frontend user, I want an app client without a client secret that supports username/password sign-in, so that the browser can sign in without holding a secret.

#### Acceptance Criteria

1. THE Infra_Template SHALL define the App_Client with client secret generation disabled.
2. THE Infra_Template SHALL configure the App_Client explicit auth flows to exactly `ALLOW_USER_PASSWORD_AUTH` and `ALLOW_REFRESH_TOKEN_AUTH`.
3. THE Infra_Template SHALL enable token revocation on the App_Client.
4. THE Infra_Template SHALL set the App_Client user existence error prevention setting to `ENABLED`.
5. THE Infra_Template SHALL output the App_Client ID as a Backend_Stack output.

### Requirement 4: Default user

**User Story:** As a demo presenter, I want a ready-to-use account after every deploy, so that I can sign in without manual Cognito steps.

#### Acceptance Criteria

1. WHEN a deploy completes AND the Default_User does not exist in the User_Pool, THE Deploy_Script SHALL create the Default_User with the welcome message suppressed and the `email_verified` attribute set to `true`.
2. WHEN a deploy completes, THE Deploy_Script SHALL set the Default_User password to `DemoPassword123` as a permanent password, so that the Default_User status is `CONFIRMED`.
3. WHEN a deploy runs AND the Default_User already exists, THE Deploy_Script SHALL complete the default user step without error and leave exactly one user with the username `aws@cloud.vn`.
4. THE Deploy_Script SHALL print the Default_User password only in the final deploy summary.

### Requirement 5: Entity functions and tables

**User Story:** As the stack owner, I want one Lambda function and one DynamoDB table per Entity, so that each Entity is isolated and simple to reason about.

#### Acceptance Criteria

1. THE Infra_Template SHALL define exactly one Entity_Function and exactly one Entity_Table for each of the six Entities.
2. THE Infra_Template SHALL configure each Entity_Function with the `nodejs24.x` runtime and code from `infra/lambda/`.
3. THE Infra_Template SHALL configure each Entity_Table with on-demand billing and a single string partition key named after the Entity's ID field.
4. THE Infra_Template SHALL pass each Entity_Function the name of its own Entity_Table and its Entity key through environment variables.
5. THE Infra_Template SHALL output the name of each Entity_Table as a Backend_Stack output.
6. THE Infra_Template SHALL reference Lambda code as a local path that `aws cloudformation package` uploads to the Artifact_Bucket.

### Requirement 6: Least-privilege IAM and logging

**User Story:** As a security reviewer, I want each function to reach only its own table and to keep logs for a short, fixed time, so that the blast radius and log cost stay small.

#### Acceptance Criteria

1. THE Infra_Template SHALL define one IAM execution role per Entity_Function.
2. THE Infra_Template SHALL grant each Entity_Function role DynamoDB actions only on the ARN of that Entity_Function's own Entity_Table.
3. THE Infra_Template SHALL grant each Entity_Function role the DynamoDB actions `GetItem`, `PutItem`, `UpdateItem`, `DeleteItem`, `Scan`, and `DescribeTable`, and no other DynamoDB actions.
4. THE Infra_Template SHALL grant each Entity_Function role CloudWatch Logs write access only on that Entity_Function's own log group.
5. THE Infra_Template SHALL define one CloudWatch Logs log group per Entity_Function with a retention of 7 days.

### Requirement 7: API routes, authorizer, and stage

**User Story:** As a frontend developer, I want a REST API with the same paths as the existing schema and Cognito protection on every method, so that the App works against the new backend without path changes.

#### Acceptance Criteria

1. THE Infra_Template SHALL define, for each Entity, the methods `GET` and `POST` on the Entity path and the methods `GET`, `PUT`, and `DELETE` on the Entity path followed by `/{<ID field>}`.
2. THE Infra_Template SHALL define `GET /time-off/balance` and `PATCH /tickets/{ticket_id}/comments`.
3. THE Infra_Template SHALL route every non-`OPTIONS` method of an Entity's paths to that Entity's Entity_Function with Lambda proxy integration.
4. THE Infra_Template SHALL protect every non-`OPTIONS` method with the Authorizer, which reads the token from the `Authorization` header and validates the token against the User_Pool.
5. THE Infra_Template SHALL deploy the HR_API to a stage named `prod`.
6. THE Infra_Template SHALL output the HR_API invoke URL of the `prod` stage, ending with `/prod/`, as a Backend_Stack output.
7. WHEN a request without a valid token reaches a protected method, THE HR_API SHALL respond with HTTP 401.
8. WHEN a request carries a valid User_Pool ID token in the `Authorization` header, THE Authorizer SHALL allow the request.

### Requirement 8: CORS

**User Story:** As a frontend user, I want the API to be callable from any host, so that the App works from localhost, Amplify, or any other origin.

#### Acceptance Criteria

1. THE Entity_Function SHALL include CORS_Headers in every response, including error responses.
2. THE Infra_Template SHALL define an `OPTIONS` method on every HR_API resource with a MOCK integration, no authorizer, and a 200 response that includes CORS_Headers.
3. THE Infra_Template SHALL define `DEFAULT_4XX` and `DEFAULT_5XX` gateway responses that include CORS_Headers.
4. WHEN the Authorizer rejects a request, THE HR_API SHALL return the 401 response with CORS_Headers.

### Requirement 9: List and get items

**User Story:** As an API client, I want to list all items of an Entity and fetch one item by ID, so that the App can show tables and detail popups.

#### Acceptance Criteria

1. WHEN the Entity_Function receives `GET` on the Entity path, THE Entity_Function SHALL respond with HTTP 200 and a JSON object whose list key property is an array of Items.
2. WHEN the employees Entity_Function receives `GET /employees`, THE Entity_Function SHALL include `total_count` set to the number of Items in the employees Entity_Table.
3. WHEN the employees Entity_Function receives `GET /employees` with a `limit` query parameter that is an integer from 1 to 100, THE Entity_Function SHALL return at most `limit` Items.
4. WHEN the employees Entity_Function receives `GET /employees` without a `limit` query parameter, THE Entity_Function SHALL return at most 50 Items.
5. WHILE more employees Items remain after the returned page, THE Entity_Function SHALL include a `next_token` string in the response.
6. WHEN the employees Entity_Function receives `GET /employees` with a `next_token` from a previous response, THE Entity_Function SHALL return the next page of Items.
7. FOR ALL employees tables and page sizes, following `next_token` from the first page to the last page SHALL return every Item exactly once (pagination completeness property).
8. IF the `limit` query parameter is not an integer from 1 to 100, or the `next_token` query parameter cannot be decoded, THEN THE Entity_Function SHALL respond with HTTP 400 and an Error_Body.
9. WHEN the Entity_Function receives `GET` on the Entity path followed by an ID that exists, THE Entity_Function SHALL respond with HTTP 200 and the Item as the JSON body.
10. IF the Entity_Function receives `GET` on the Entity path followed by an ID that does not exist, THEN THE Entity_Function SHALL respond with HTTP 404 and an Error_Body.

### Requirement 10: Create items

**User Story:** As an API client, I want to create items with server-generated IDs and timestamps, so that records are consistent without client coordination.

#### Acceptance Criteria

1. THE Entity_Registry SHALL define the required create fields of each Entity as the `required` list of the matching `POST` request body in `api-schema.json`.
2. WHEN the Entity_Function receives `POST` on the Entity path with a JSON object body that contains every required create field, THE Entity_Function SHALL store a new Item and respond with HTTP 201 and the stored Item.
3. WHEN the Entity_Function creates an Item, THE Entity_Function SHALL set the ID field to the Entity's ID_Prefix followed by a random unique value, ignoring any ID field in the request body.
4. WHEN the Entity_Function creates an Item, THE Entity_Function SHALL set `created_at` and `updated_at` to the same current time in ISO 8601 UTC format.
5. WHEN the time-off Entity_Function creates an Item without a `status` field, THE Entity_Function SHALL set `status` to `pending`.
6. WHEN the tickets Entity_Function creates an Item without a `status` field, THE Entity_Function SHALL set `status` to `open`.
7. IF the `POST` body is not valid JSON or is not a JSON object, THEN THE Entity_Function SHALL respond with HTTP 400 and an Error_Body.
8. IF the `POST` body is missing one or more required create fields, or a required field is an empty string, THEN THE Entity_Function SHALL respond with HTTP 400 and an Error_Body that names each missing field.
9. FOR ALL valid create bodies, a `POST` followed by `GET` of the returned ID SHALL return an Item equal to the `POST` response (create/read round-trip property).

### Requirement 11: Update items

**User Story:** As an API client, I want to update an existing item by sending only the changed fields, so that I can change a record without resending everything.

#### Acceptance Criteria

1. WHEN the Entity_Function receives `PUT` on the Entity path followed by an existing ID with a JSON object body, THE Entity_Function SHALL merge the body fields into the stored Item and respond with HTTP 200 and the updated Item.
2. WHEN the Entity_Function updates an Item, THE Entity_Function SHALL keep the ID field and `created_at` unchanged and set `updated_at` to the current time in ISO 8601 UTC format.
3. IF the Entity_Function receives `PUT` for an ID that does not exist, THEN THE Entity_Function SHALL respond with HTTP 404 and an Error_Body and leave the Entity_Table unchanged.
4. IF the `PUT` body is not valid JSON or is not a JSON object, THEN THE Entity_Function SHALL respond with HTTP 400 and an Error_Body.
5. FOR ALL existing Items and update bodies, applying the same `PUT` twice SHALL produce the same stored fields as applying the `PUT` once, except `updated_at` (idempotence property).

### Requirement 12: Delete items

**User Story:** As an API client, I want to delete an item by ID, so that I can remove test records.

#### Acceptance Criteria

1. WHEN the Entity_Function receives `DELETE` on the Entity path followed by an existing ID, THE Entity_Function SHALL remove the Item and respond with HTTP 204 and an empty body.
2. IF the Entity_Function receives `DELETE` for an ID that does not exist, THEN THE Entity_Function SHALL respond with HTTP 404 and an Error_Body.
3. WHEN an Item has been deleted, THE Entity_Function SHALL respond with HTTP 404 to a `GET` of that Item's ID.

### Requirement 13: Time-off balance

**User Story:** As an HR viewer, I want to see how many days off remain per type, so that the balance panel in the App shows real numbers.

#### Acceptance Criteria

1. THE time-off Entity_Function SHALL define a Yearly_Allowance for each time-off type used in the Seed_Data.
2. WHEN the time-off Entity_Function receives `GET /time-off/balance`, THE Entity_Function SHALL respond with HTTP 200 and, for each time-off type, the Yearly_Allowance, the days used, and the days remaining (Yearly_Allowance minus days used).
3. THE time-off Entity_Function SHALL count days used as the sum, over Items with `status` equal to `approved`, of the inclusive number of calendar days from `start_date` to `end_date`.
4. WHERE the `employee_id` query parameter is set, THE time-off Entity_Function SHALL count only Items whose `employee_id` equals the parameter value and include `employee_id` in the response.
5. WHEN the time-off Entity_Function computes the balance, THE Entity_Function SHALL exclude Items with `status` other than `approved` from days used.
6. FOR ALL sets of time-off Items, adding an Item with `status` other than `approved` SHALL leave the balance unchanged (metamorphic property).

### Requirement 14: Ticket comments

**User Story:** As a support agent, I want to add a comment to a ticket that records who wrote the comment and when, so that the ticket history is traceable.

#### Acceptance Criteria

1. WHEN the tickets Entity_Function receives `PATCH /tickets/{ticket_id}/comments` for an existing ticket with a non-empty string `comment`, THE Entity_Function SHALL append `{comment, author, created_at}` to the ticket's `comments` array and respond with HTTP 200 and the updated ticket.
2. THE tickets Entity_Function SHALL set the comment `author` to the `email` claim of the caller's token as provided by the Authorizer.
3. IF the caller's token has no `email` claim, THEN THE tickets Entity_Function SHALL set the comment `author` to `unknown`.
4. IF the `comment` field is missing, not a string, or empty after trimming, THEN THE tickets Entity_Function SHALL respond with HTTP 400 and an Error_Body.
5. IF the ticket does not exist, THEN THE tickets Entity_Function SHALL respond with HTTP 404 and an Error_Body.
6. WHEN a comment is appended, THE tickets Entity_Function SHALL keep all earlier comments in their original order and set the ticket `updated_at` to the current time.
7. FOR ALL tickets, appending N comments SHALL increase the length of `comments` by exactly N (invariant property).

### Requirement 15: Error handling

**User Story:** As an API client, I want consistent JSON errors, so that the App can show clear messages.

#### Acceptance Criteria

1. THE Entity_Function SHALL return every error response with `Content-Type: application/json` and an Error_Body.
2. IF the Entity_Function receives an HTTP method that the Entity_Function does not support for the requested path, THEN THE Entity_Function SHALL respond with HTTP 405 and an Error_Body.
3. IF an unexpected error occurs while the Entity_Function handles a request, THEN THE Entity_Function SHALL log the error and respond with HTTP 500 and an Error_Body with a generic message.
4. THE Entity_Function SHALL exclude tokens, the `Authorization` header, and stack traces from every Error_Body and log entry.

### Requirement 16: Deploy script pre-checks and menu

**User Story:** As the stack owner, I want the deploy script to check my tools and account and then let me choose an action, so that I don't deploy into the wrong account by mistake.

#### Acceptance Criteria

1. THE Deploy_Script SHALL be a bash script that enables `set -euo pipefail`.
2. WHEN the Deploy_Script starts, THE Deploy_Script SHALL check that AWS CLI version 2 and Node.js version 20 or later are installed, and exit with a non-zero status and a message naming the missing tool if either check fails.
3. WHEN the Deploy_Script starts, THE Deploy_Script SHALL call `aws sts get-caller-identity` and print the AWS account ID, the region, and the Backend_Stack name.
4. IF the AWS credentials check fails, THEN THE Deploy_Script SHALL print a message explaining that credentials are missing or invalid and exit with a non-zero status.
5. WHEN the pre-checks pass, THE Deploy_Script SHALL show a menu with the options `1) Deploy (create or update)` and `2) Delete all stack`.
6. IF the user enters a value other than `1` or `2`, THEN THE Deploy_Script SHALL print an error and exit with a non-zero status without changing resources.
7. THE Deploy_Script SHALL parse AWS CLI output with `--query` and `--output text` or with Node.js, without requiring `jq`.
8. THE Deploy_Script SHALL quote every interpolated variable in shell commands.

### Requirement 17: Deploy action

**User Story:** As the stack owner, I want one menu choice to create or update the whole backend and wire the frontend to the backend, so that a single run leaves a working demo.

#### Acceptance Criteria

1. WHEN the user chooses Deploy AND the Artifact_Bucket does not exist, THE Deploy_Script SHALL create the Artifact_Bucket in the selected region with all public access blocked and default SSE-S3 encryption.
2. WHEN the user chooses Deploy, THE Deploy_Script SHALL package the Infra_Template with `aws cloudformation package` into the Artifact_Bucket.
3. WHEN packaging completes, THE Deploy_Script SHALL deploy the packaged template with `aws cloudformation deploy` using `CAPABILITY_IAM` and `--no-fail-on-empty-changeset`.
4. WHEN the stack deploy completes, THE Deploy_Script SHALL create a new HR_API deployment for the `prod` stage.
5. WHEN the HR_API deployment completes, THE Deploy_Script SHALL read the Backend_Stack outputs and perform the Default_User step (Requirement 4).
6. WHEN the Backend_Stack outputs are read, THE Deploy_Script SHALL write the Config_Module with `apiBaseUrl`, `region`, `userPoolId`, and `clientId` set from the outputs.
7. WHEN every Entity_Table is empty after the deploy, THE Deploy_Script SHALL load the Seed_Data into the Entity_Tables.
8. WHILE any Entity_Table contains at least one Item, THE Deploy_Script SHALL skip seeding and print that existing data was kept.
9. WHEN the Deploy action completes, THE Deploy_Script SHALL print the HR_API URL, the App sign-in username `aws@cloud.vn`, the Default_User password, and the commands to run the App locally and to reset data.
10. IF any AWS CLI step fails during Deploy, THEN THE Deploy_Script SHALL stop, print the failing step name, and exit with a non-zero status.

### Requirement 18: Delete all action

**User Story:** As the stack owner, I want to remove everything the deploy created after an explicit confirmation, so that no cost or stray resources remain.

#### Acceptance Criteria

1. WHEN the user chooses Delete all stack, THE Deploy_Script SHALL ask the user to type the Backend_Stack name to confirm.
2. IF the typed text does not equal the Backend_Stack name, THEN THE Deploy_Script SHALL print that deletion was cancelled and exit without changing resources.
3. WHEN the user confirms deletion, THE Deploy_Script SHALL delete the Backend_Stack and wait until stack deletion completes.
4. WHEN stack deletion completes, THE Deploy_Script SHALL delete every object and object version in the Artifact_Bucket and then delete the Artifact_Bucket.
5. WHEN the Artifact_Bucket is removed, THE Deploy_Script SHALL rewrite the Config_Module with every APP_CONFIG value set to an empty string.
6. IF the Backend_Stack or the Artifact_Bucket does not exist, THEN THE Deploy_Script SHALL skip that removal step, print that the resource was not found, and continue.

### Requirement 19: Reset data script

**User Story:** As a demo presenter, I want to restore the demo data with one command, so that every demo starts from the same state.

#### Acceptance Criteria

1. WHEN the Reset_Script starts, THE Reset_Script SHALL read the Entity_Table names from the Backend_Stack outputs.
2. IF the Backend_Stack does not exist or an Entity_Table output is missing, THEN THE Reset_Script SHALL print an error and exit with a non-zero status without changing data.
3. WHEN the Reset_Script runs without the `--yes` flag, THE Reset_Script SHALL ask for confirmation and exit without changes unless the user confirms.
4. WHERE the `--yes` flag is given, THE Reset_Script SHALL skip the confirmation prompt.
5. WHEN the reset is confirmed, THE Reset_Script SHALL scan each Entity_Table for keys and delete every Item with batch-write requests, keeping each Entity_Table in place.
6. WHEN all Items are deleted from an Entity_Table, THE Reset_Script SHALL write the Seed_Data of that Entity into the Entity_Table.
7. THE Reset_Script SHALL send batch-write requests with at most 25 items per request.
8. IF a batch-write response contains `UnprocessedItems`, THEN THE Reset_Script SHALL resend the unprocessed items with increasing delay, up to 5 attempts, and exit with a non-zero status if items remain unprocessed.
9. WHEN the reset completes, THE Reset_Script SHALL print the Item count of each Entity_Table.
10. THE Deploy_Script SHALL use the same seeding logic as the Reset_Script for the first-deploy seed (Requirement 17.7).

### Requirement 20: DynamoDB JSON converter

**User Story:** As a script maintainer, I want one helper that turns plain JSON into DynamoDB batch-write requests, so that the scripts don't need `jq`.

#### Acceptance Criteria

1. WHEN the DDB_Converter receives a Seed_Data file and a table name in put mode, THE DDB_Converter SHALL print one or more DynamoDB `batch-write-item` request JSON documents, each with at most 25 `PutRequest` entries in DynamoDB attribute-value format.
2. WHEN the DDB_Converter receives DynamoDB scan output, a table name, and a key name in delete mode, THE DDB_Converter SHALL print one or more `batch-write-item` request JSON documents, each with at most 25 `DeleteRequest` entries.
3. THE DDB_Converter SHALL convert strings, numbers, booleans, null, arrays, and nested objects to the matching DynamoDB attribute types.
4. THE DDB_Converter SHALL convert DynamoDB attribute-value format back to plain JSON.
5. FOR ALL plain JSON Items made of the supported types, converting to DynamoDB attribute-value format and back SHALL produce an Item equal to the original (round-trip property).
6. IF the input file is missing or is not valid JSON, THEN THE DDB_Converter SHALL print an error to standard error and exit with a non-zero status.

### Requirement 21: Seed data

**User Story:** As a demo presenter, I want small, realistic demo data with valid links between records, so that every tab and the balance panel show sensible content.

#### Acceptance Criteria

1. THE Seed_Data SHALL contain from 5 to 10 Items for each Entity.
2. THE Seed_Data SHALL give every Item a unique ID field value that starts with the Entity's ID_Prefix, and every required create field of the Entity.
3. THE Seed_Data SHALL give every time-off Item and every ticket Item an `employee_id` that matches an `employee_id` in the employees Seed_Data.
4. THE Seed_Data SHALL include exactly one employee Item with `email` equal to `aws@cloud.vn`.
5. THE Seed_Data SHALL include at least one time-off Item with `status` equal to `approved`.
6. THE Seed_Data SHALL include fictional names and `example.com` or `cloud.vn` email addresses only.

### Requirement 22: Frontend settings split and generated config

**User Story:** As a frontend user, I want the App to open on the Sign-in screen after a deploy, so that I don't have to type connection values by hand.

#### Acceptance Criteria

1. THE Settings_Module SHALL provide the settings validation, normalization, storage, and storage key exports that `js/config.js` provides before this feature.
2. THE App SHALL import settings logic from the Settings_Module in `js/app.js`, `js/api.js`, `js/ui/settings-view.js`, and the Test_Suite.
3. THE Config_Module SHALL export only APP_CONFIG, with the keys `apiBaseUrl`, `region`, `userPoolId`, and `clientId`, and no other keys.
4. THE Config_Module committed to the repository SHALL set the four APP_CONFIG values either all to empty strings or all to values in these formats: `apiBaseUrl` as `https://<api-id>.execute-api.<region>.amazonaws.com/prod/`, `region` as an AWS region code (for example `ap-southeast-1`), `userPoolId` as `<region>_<id>`, and `clientId` as an alphanumeric string.
5. WHEN settings are stored in the browser, THE Settings_Module SHALL return the stored settings from `loadSettings`.
6. WHEN no settings are stored in the browser AND APP_CONFIG `apiBaseUrl` and `clientId` are both non-empty, THE Settings_Module SHALL return settings built from APP_CONFIG with an empty client secret from `loadSettings`.
7. WHEN no settings are stored in the browser AND APP_CONFIG `apiBaseUrl` or `clientId` is empty, THE Settings_Module SHALL return null from `loadSettings`, so that the App shows the first-run Settings screen.
8. THE Settings_Module SHALL treat the client secret as optional in validation.
9. THE App SHALL label the Client Secret field on the Settings screen as optional.
10. THE App SHALL send only `GET` requests to the HR_API.

### Requirement 23: Sign-in without client secret

**User Story:** As a frontend user, I want to sign in with an app client that has no secret, so that the browser never needs a secret.

#### Acceptance Criteria

1. WHILE the client secret in settings is empty, THE Auth_Module SHALL send `InitiateAuth` requests without the `SECRET_HASH` auth parameter for both `USER_PASSWORD_AUTH` and `REFRESH_TOKEN_AUTH`.
2. WHILE the client secret in settings is non-empty, THE Auth_Module SHALL include `SECRET_HASH` in `InitiateAuth` requests as before this feature.
3. WHEN the Test_Suite runs after the frontend changes, THE Test_Suite SHALL pass every test that passed before this feature, with only import paths updated.

### Requirement 24: Documentation and repository layout

**User Story:** As a new team member, I want the README to explain how to deploy, reset, and call the backend, so that I can run the demo without help.

#### Acceptance Criteria

1. THE repository SHALL place every new file under `infra/`, `js/`, or `tests/`, and add no new file at the repository root.
2. THE README SHALL include a backend section that describes the Backend_Stack resources, the region `ap-southeast-1`, the stack name prefix, the Deploy_Script menu, and the Reset_Script usage.
3. THE README SHALL include a `curl` example for each of list, get, create, update, and delete against the HR_API, using placeholders for the URL and token.
4. THE README SHALL state that the App_Client has no client secret, that the Default_User password is a demo password, and that the Config_Module holds only public IDs that may be committed after a deploy.
5. THE `api-schema.json` file SHALL use a placeholder server URL instead of a real API ID.
6. THE `api-schema.json` file SHALL define the `PUT` and `DELETE` routes on each Entity detail path.

### Requirement 25: Backend tests

**User Story:** As a developer, I want backend tests that run with plain Node and no AWS access, so that I can check the handlers and data before deploying.

#### Acceptance Criteria

1. THE Test_Suite SHALL include backend tests in files named `tests/backend-*.test.mjs` that run with `node --test "tests/*.test.mjs"`.
2. THE Test_Suite SHALL run the Entity_Function handlers against the Fake_DB without network access.
3. THE Entity_Function modules SHALL load the AWS SDK only when the first DynamoDB call is made, so that the modules import in Node.js without the AWS SDK installed.
4. THE Test_Suite SHALL check that every Seed_Data file satisfies Requirement 21.
5. THE Test_Suite SHALL check that the DDB_Converter output has the `batch-write-item` request format with at most 25 requests per document.
6. THE Test_Suite SHALL check that the set of routes in the Entity_Registry equals the set of routes defined in the Infra_Template.
7. THE Test_Suite SHALL check that the Entity paths, ID fields, and list keys in the Entity_Registry equal the values in `js/entities.js`.

### Requirement 26: Credential handling

**User Story:** As a security reviewer, I want no secrets or passwords stored in the repository or exposed outside the terminal summary, so that publishing the repository leaks nothing.

#### Acceptance Criteria

1. THE repository SHALL contain no Cognito client secret, AWS access key, or session token.
2. THE Deploy_Script SHALL write only `apiBaseUrl`, `region`, `userPoolId`, and `clientId` into the Config_Module.
3. THE Deploy_Script SHALL pass the Default_User password to AWS CLI commands without printing the password before the final summary.
4. THE Deploy_Script SHALL disable shell command tracing (`set -x`) while handling the Default_User password.
