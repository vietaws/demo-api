# HR Viewer

HR Viewer is a read-only web frontend for the **Workshop HR System API**. That API is an Amazon API Gateway REST API (`prod` stage) protected by an Amazon Cognito user pool, and its contract is in [`api-schema.json`](api-schema.json).

The repository also contains a demo backend in [`infra/`](infra/) that implements this API in `ap-southeast-1` (Singapore). See [Backend](#backend). The app works with that backend or with any other backend that follows the same contract.

The app shows each entity (employees, job listings, time off, tickets, emails, calendar events) as a tab with a table. Clicking an ID opens a detail popup. Each tab has a manual Refresh button that marks new and updated rows.

The app is plain HTML, CSS, and JavaScript ES modules. There is no framework, no bundler, no build step, and no runtime dependency. The browser calls Cognito and API Gateway directly.

## Scope

The repository has two parts:

- **Frontend** (`index.html`, `css/`, `js/`): the HR Viewer app. It stays read-only and sends only `GET` requests, even though the demo backend also supports create, update, and delete.
- **Backend** (`infra/`): an AWS CloudFormation stack, deploy and reset scripts, Lambda function code, and seed data. You run it from your machine with the AWS CLI. The app never calls the scripts.

The app depends on two backend settings it cannot change. The demo backend sets both:

| Dependency | Why | What happens if it's missing |
|---|---|---|
| The Cognito app client allows `ALLOW_USER_PASSWORD_AUTH` | The app signs in with `InitiateAuth` and `USER_PASSWORD_AUTH` | The Sign-in screen says username/password sign-in isn't enabled |
| API Gateway returns CORS headers that allow the app's origin and the `Authorization` header, including on gateway error responses (4xx/5xx) | The browser calls the API from a different origin | Requests fail with a network banner that shows the app's origin |

If you use a different backend and either setting is missing, ask the backend owner to fix it.

## Project layout

The app files are at the repository root. The backend is under `infra/`.

```
index.html              Page shell and Content-Security-Policy <meta> tag
package.json            {"private":true,"type":"module"} so Node tests can import js/ as ES modules
amplify.yml             Amplify Hosting build spec (see Deploy to AWS Amplify Hosting)
css/styles.css          AWS-style colors, layout, badges, dialog
js/
  app.js                Startup and view routing (Settings, Sign-in, Main)
  settings.js           Settings validation and localStorage, with fallback to APP_CONFIG
  config.js             APP_CONFIG public connection values, filled by infra/deploy-infra.sh and committed
  auth.js               Cognito sign-in and renewal, optional SECRET_HASH, session in sessionStorage
  api.js                Authorized GET with ID/access token fallback and error mapping
  entities.js           The six entity tabs and their paths
  normalize.js          Finds the list, ID field, and columns in unknown response shapes
  format.js             Dates, summaries, labels, status badge colors
  collection.js         Client-side filter and pagination
  diff.js               New/Updated detection on Refresh
  dom.js                Element helper (text nodes only, no HTML strings)
  ui/                   Settings, Sign-in, Main view, table, detail modal, balance panel, error banner
infra/                  Backend (not part of the app)
  cfn.yaml              CloudFormation template for the backend stack
  deploy-infra.sh       Deploy script: menu with 1) Deploy and 2) Delete all
  reset-data.sh         Restores the seed data in all six tables
  lib/
    aws-helpers.sh      Stack name and region defaults, prefix check, tool and credential checks
    seed-lib.sh         Seeding logic shared by both scripts
  lambda/               Lambda code: one module per entity, plus lib/ (CRUD core, DynamoDB adapter, HTTP helpers)
  scripts/ddb-json.mjs  Converts seed JSON and scan output into DynamoDB batch-write requests
  seed/                 Seed data, one JSON file per entity
tests/                  Node unit and property tests for frontend and backend (not part of the app)
  helpers/              Fake DynamoDB, seeded random generators, YAML reader used by the tests
.kiro/                  Spec documents (not part of the app)
api-schema.json         API contract (not part of the app)
README.md
.gitignore              Git ignore rules (includes node_modules/)
```

## Run locally

ES modules don't load from `file://`, so serve the repository root over HTTP. Use either command and open the URL it prints:

```bash
npx serve .
# or
python3 -m http.server 8080   # then open http://localhost:8080
```

The API Gateway CORS settings must allow the local origin (for example `http://localhost:8080`) for API calls to work. The demo backend allows every origin.

## Run tests

From the repository root, with Node.js 20 or later (no `npm install` needed):

```bash
node --test "tests/*.test.mjs"
```

The suite covers the frontend and the backend. Backend tests are the `tests/backend-*.test.mjs` files. They run the Lambda handlers against an in-memory fake DynamoDB and check the template, scripts, and seed data. They need no AWS account and no network.

Keep the quotes. Passing the bare `tests/` directory doesn't work.

## Deploy to AWS Amplify Hosting

Amplify serves the app files as static files from the repository root. Pick one method.

### Option A: Manual deploy (no Git)

Upload only the app files: `index.html`, `css/`, and `js/`. Don't upload the whole repository. `package.json` isn't needed.

If you ran `infra/deploy-infra.sh` first, `js/config.js` holds your backend's connection values and the deployed app opens on the Sign-in screen. If `js/config.js` has empty values, the app opens on the Settings screen.

1. Zip the three items so `index.html` is at the top level of the archive. If it sits inside a folder, Amplify returns "Access Denied". Write the zip outside the repository so the root stays clean:
   ```bash
   zip -r ../hr-viewer.zip index.html css js
   ```
2. Open the [Amplify console](https://console.aws.amazon.com/amplify/) and choose **Create new app**.
3. Choose **Deploy without Git**, then **Next**.
4. Enter an app name and a branch name (for example `production`).
5. For **Method**, choose **Drag and drop**, then drop or choose the zip file.
6. Choose **Save and deploy**.

To update the site, upload a new zip to the same app.

Source: [Deploying an application to Amplify without a Git repository](https://docs.aws.amazon.com/amplify/hosting/userguide/manual-deploys.html).

### Option B: Git-connected deploy

1. In the Amplify console, create an app from your Git provider and choose this repository and branch.
2. Save and deploy.

The repository contains an `amplify.yml` file. For every branch that has this file, Amplify uses it instead of the build spec in the console. It runs no build and publishes only `index.html`, `css/`, and `js/` from the repository root.

If you remove `amplify.yml`, Amplify uses the console build spec instead. To set it, open **Hosting** > **Build settings**, choose **Edit** in **App build specification**, and paste:

```yaml
version: 1
frontend:
  phases:
    build:
      commands: []
  artifacts:
    baseDirectory: /
    files:
      - '**/*'
```

`baseDirectory: /` publishes the repository root as the site root, and `'**/*'` publishes every committed file.

The deployed app reads `js/config.js` as committed on the branch. After you run Deploy, commit and push `js/config.js` so the Amplify build gets your backend's values and the app opens on the Sign-in screen. The file holds only public IDs. See [Security notes](#security-notes).

Sources: [Editing the build specification](https://docs.aws.amazon.com/amplify/hosting/userguide/edit-build-settings.html), [Build specification reference](https://docs.aws.amazon.com/amplify/hosting/userguide/yml-specification-syntax.html).

### Accepted trade-off: non-app files may be public

With a Git-connected deploy that publishes `'**/*'` (no `amplify.yml`), the published site contains every committed file in the root. Anyone who knows the URL can fetch `infra/`, `tests/`, `.kiro/`, `api-schema.json`, and `README.md`. `node_modules/` is git-ignored, but it would be reachable too if it were ever committed. This is accepted because none of these files contains a secret. Credentials are only typed into the browser at run time.

Never commit credentials (Client Secret, passwords, tokens, or AWS keys) to this repository, including in tests, specs, or notes. Anything committed to the root can be published. The manual deploy (Option A) and the `amplify.yml` in the repository publish only the app files, so they avoid this exposure.

### After the first deploy

Open `https://<branch>.<app-id>.amplifyapp.com`, complete the first-run settings below if the Settings screen opens, and run **Test connection**. If it reports a CORS failure, the API Gateway owner must allow that origin. The app works from any origin, including `http://localhost` and the Amplify domain, as long as CORS allows it.

## First-run settings

The app gets its connection values from one of two places:

1. **Settings saved in this browser** (`localStorage`). These always win.
2. **`js/config.js`**, when nothing is saved. At the end of Deploy, `infra/deploy-infra.sh` fills this file with `apiBaseUrl`, `region`, `userPoolId`, and `clientId` from the stack outputs. When `apiBaseUrl` and `clientId` are set, the app skips the Settings screen and opens on Sign-in. When they are empty (a fresh clone, or after Delete all), the app opens on the Settings screen.

To connect by hand (another backend, or to override `js/config.js`), open the Settings screen and type each value:

| Settings field | What to enter |
|---|---|
| API Base URL | The API Gateway invoke URL including the stage, for example `https://<api-id>.execute-api.ap-southeast-1.amazonaws.com/prod/` (the `ApiUrl` stack output for the demo backend) |
| Cognito region | Filled in automatically from the Base URL. Check that it matches the region of the user pool (`ap-southeast-1` for the demo backend) |
| Client ID | The Cognito app client ID (the `UserPoolClientId` stack output for the demo backend) |
| Client Secret (optional) | Leave empty for the demo backend, whose app client has no secret. Enter it only if your backend's app client has a secret |

Then:

1. Choose **Save**. The Sign-in screen opens.
2. Sign in with your username and password. The password is never stored. For the demo backend the user is `aws@cloud.vn` with the demo password `DemoPassword123`.
3. Open **Settings** in the header and choose **Test connection**. It calls `GET /employees?limit=1` and reports which token type (ID or access) the API accepted.

Saving changed settings signs you out. **Clear settings** removes the saved settings, the session, and cached data. After that the app falls back to `js/config.js` again. Signing out or reloading keeps the settings.

## Backend

`infra/` deploys a demo HR backend as one CloudFormation stack. It serves the same paths as `api-schema.json` and adds create, update, and delete.

### Prerequisites

- AWS CLI version 2, with credentials for the target account (for example `aws configure` or `aws sso login`)
- Node.js 20 or later
- bash (macOS bash 3.2 works)

`jq` isn't needed. The scripts parse AWS CLI output with `--query` and `--output text`, and shape JSON with Node.js.

### Stack name and region

| Setting | Default | Override |
|---|---|---|
| Stack name | `vietvn-demo-hr-api` | `STACK_NAME` environment variable. It must start with `vietvn-demo-`, or the scripts stop before changing anything |
| Region | `ap-southeast-1` | `AWS_REGION` environment variable |

Both scripts use the same rules. Example:

```bash
STACK_NAME=vietvn-demo-hr-test AWS_REGION=ap-southeast-1 infra/deploy-infra.sh
```

Before the menu, the deploy script checks the AWS CLI and Node.js versions, checks your credentials with `aws sts get-caller-identity`, and prints the account, region, and stack name.

### What the stack creates

| Resource | Details |
|---|---|
| Cognito user pool | `${STACK_NAME}-users`. Email is the username. Only admins can create users |
| Cognito app client | `${STACK_NAME}-web`. **No client secret.** Allows `USER_PASSWORD_AUTH` and refresh tokens |
| API Gateway REST API | Stage `prod`. A Cognito authorizer reads the token from the `Authorization` header on every method except `OPTIONS`. CORS allows origin `*`, including on the `DEFAULT_4XX` and `DEFAULT_5XX` gateway responses, so a 401 from the authorizer still reaches the browser |
| Lambda functions | Six functions, one per entity, runtime `nodejs24.x`, Lambda proxy integration |
| DynamoDB tables | Six tables, one per entity, named `${STACK_NAME}-<entity>`, on-demand billing, partition key = the entity's ID field |
| IAM roles | One role per function, allowed to use only its own table and its own log group |
| CloudWatch log groups | One per function, 7-day retention |

The deploy script also creates an S3 artifact bucket outside the stack for the packaged Lambda code: `${STACK_NAME}-artifacts-${ACCOUNT_ID}-${AWS_REGION}`. It has all public access blocked and SSE-S3 default encryption. Bucket names can be at most 63 characters, so a long `STACK_NAME` stops the script.

### Deploy script menu

Run from the repository root:

```bash
infra/deploy-infra.sh
```

```
1) Deploy (create or update)
2) Delete all stack
```

**1) Deploy (create or update)** runs these steps and stops at the first failed step, printing its name:

1. Creates the artifact bucket if it doesn't exist.
2. Packages the template and Lambda code with `aws cloudformation package`.
3. Deploys the stack with `aws cloudformation deploy` (`CAPABILITY_IAM`, `--no-fail-on-empty-changeset`). Running Deploy again updates the stack.
4. Creates a new API deployment of the `prod` stage, so route changes take effect.
5. Creates the default user `aws@cloud.vn` if it doesn't exist and sets the permanent password `DemoPassword123`, so the user is `CONFIRMED` and can sign in without a password change.
6. Fills `js/config.js` with the API URL, region, user pool ID, and client ID. Commit this file after deploying so Git-connected Amplify deploys get the values.
7. Loads the seed data from `infra/seed/` only when all six tables are empty. If any table has items, it keeps the existing data and says so.
8. Prints the API URL, the username, the password, the command to run the app locally, and the reset command.

**2) Delete all stack** asks you to type the stack name. If the text doesn't match, it cancels and changes nothing. If it matches, it:

1. Deletes the stack and waits until deletion completes. This removes the user pool, the API, the functions, the tables and their data, the roles, and the log groups.
2. Deletes every object and object version in the artifact bucket, then deletes the bucket.
3. Resets the four values in `js/config.js` to empty strings. Commit the file so Git-connected Amplify deploys stop pointing at the deleted backend.

If the stack or the bucket doesn't exist, that step prints "not found" and the script continues.

To skip the menu, pass the action as an argument or set `DEPLOY_ACTION`:

```bash
infra/deploy-infra.sh deploy       # same as menu choice 1 (or DEPLOY_ACTION=1)
infra/deploy-infra.sh delete       # same as menu choice 2 (or DEPLOY_ACTION=2)
```

Delete still asks you to type the stack name. Without a terminal (for example in CI), set `CONFIRM_STACK_NAME` to the stack name instead. Otherwise Delete cancels and exits with status 1.

### Reset the demo data

```bash
infra/reset-data.sh          # asks for confirmation
infra/reset-data.sh --yes    # no prompt (also -y)
```

The reset script reads the six table names from the stack outputs. It stops with an error and changes nothing if the stack or any table output is missing. After confirmation, it deletes every item in each table, keeps the tables, writes the seed data again, and prints the item count of each table. Without `--yes`, it needs a terminal for the prompt. In CI or other non-interactive shells, pass `--yes`.

### Endpoints

All paths are relative to the `ApiUrl` stack output (`https://<api-id>.execute-api.ap-southeast-1.amazonaws.com/prod/`). Every method needs a valid ID token from the user pool in the `Authorization` header. The app uses only the `GET` routes.

| Entity | List and create | Get, update, delete | List key | Extra route |
|---|---|---|---|---|
| Employees | `GET`, `POST /employees` | `GET`, `PUT`, `DELETE /employees/{employee_id}` | `employees` | |
| Job listings | `GET`, `POST /job-listings` | `GET`, `PUT`, `DELETE /job-listings/{job_id}` | `job_listings` | |
| Time off | `GET`, `POST /time-off` | `GET`, `PUT`, `DELETE /time-off/{request_id}` | `requests` | `GET /time-off/balance[?employee_id=...]` |
| Tickets | `GET`, `POST /tickets` | `GET`, `PUT`, `DELETE /tickets/{ticket_id}` | `tickets` | `PATCH /tickets/{ticket_id}/comments` with `{"comment":"..."}` |
| Emails | `GET`, `POST /emails` | `GET`, `PUT`, `DELETE /emails/{message_id}` | `emails` | |
| Calendar | `GET`, `POST /calendar/events` | `GET`, `PUT`, `DELETE /calendar/events/{event_id}` | `events` | |

Behavior:

- `GET /employees` returns at most `limit` items (1 to 100, default 50), `total_count`, and a `next_token` while more items remain. The other lists return all items.
- `POST` returns `201` with the stored item. The server sets the ID, `created_at`, and `updated_at`, and ignores an ID in the body. Required fields are the `required` list of each `POST` body in `api-schema.json`.
- `PUT` merges the body fields into the item and returns `200`. The ID and `created_at` don't change.
- `DELETE` returns `204` with an empty body.
- `GET /time-off/balance` returns, per time-off type, the yearly allowance, the days used by approved requests, and the days remaining.
- The comments route appends `{comment, author, created_at}` to the ticket. `author` is the caller's `email` claim.
- Errors return JSON with a message: `400` for bad input, `404` for a missing ID, `405` for an unsupported method, `500` for unexpected errors, and `401` from the authorizer for a missing or invalid token.

### Call the API with curl

Get an ID token for the default user. Replace `<CLIENT_ID>` with the `UserPoolClientId` stack output (also in `js/config.js` after a deploy):

```bash
ID_TOKEN=$(aws cognito-idp initiate-auth \
  --region ap-southeast-1 \
  --auth-flow USER_PASSWORD_AUTH \
  --client-id <CLIENT_ID> \
  --auth-parameters USERNAME=aws@cloud.vn,PASSWORD=DemoPassword123 \
  --query AuthenticationResult.IdToken --output text)
```

No `SECRET_HASH` is needed because the app client has no secret. The token is valid for one hour.

The examples use `<API_URL>` for the `ApiUrl` stack output (it ends with `/prod/`) and `<ID_TOKEN>` for the token. With the variable above, use `$ID_TOKEN`.

List:

```bash
curl -s "<API_URL>employees?limit=5" \
  -H "Authorization: Bearer <ID_TOKEN>"
```

Get:

```bash
curl -s "<API_URL>employees/EMP-0001" \
  -H "Authorization: Bearer <ID_TOKEN>"
```

Create:

```bash
curl -s -X POST "<API_URL>employees" \
  -H "Authorization: Bearer <ID_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"first_name":"An","last_name":"Pham","email":"an.pham@example.com","department":"Finance"}'
```

The response contains the new `employee_id`. Use it in the next two calls.

Update:

```bash
curl -s -X PUT "<API_URL>employees/<EMPLOYEE_ID>" \
  -H "Authorization: Bearer <ID_TOKEN>" \
  -H "Content-Type: application/json" \
  -d '{"position":"Accountant"}'
```

Delete:

```bash
curl -s -i -X DELETE "<API_URL>employees/<EMPLOYEE_ID>" \
  -H "Authorization: Bearer <ID_TOKEN>"
```

`-i` prints the `204 No Content` status line, because the body is empty.

### Cost

The tables use on-demand billing, and Lambda, API Gateway, and Cognito charge per use, so an idle stack costs little. Log storage and the artifact bucket still cost a small amount. Run **Delete all stack** when you're done with the demo.

### Security notes

- `DemoPassword123` is a **demo password** for the demo user `aws@cloud.vn`. It is in `infra/deploy-infra.sh` and this README, so treat it as public. Don't reuse it, and don't store real data in the demo backend. The deploy script prints it only in the final summary and turns off shell tracing while it uses it.
- The app client has **no client secret**. The browser signs in without `SECRET_HASH`, and no secret exists to leak.
- `js/config.js` contains only public IDs: the API URL, region, user pool ID, and client ID. It contains no secret and no credentials (no password, token, or AWS key), so it is safe to commit. Commit it after each Deploy, and again after Delete all, which resets the values to empty strings. A Git-connected Amplify deploy publishes the committed copy, so every deployed branch points at the backend whose values are committed on it.

## Security notice

The app stores credentials in this browser:

- The Client Secret, if you enter one, and the remembered token type are in `localStorage`. They stay until you choose Clear settings.
- The ID, access, and refresh tokens are in `sessionStorage`. They are removed on sign-out or when the tab closes.

Anyone with access to the browser profile, and any script running on the page, can read these values. This risk was accepted for this workshop app. The app reduces it as follows:

- A Content-Security-Policy `<meta>` tag allows scripts, styles, images, and fonts from the app's own origin only, and network calls only to the app's origin and `https://*.amazonaws.com`.
- No third-party scripts, styles, or fonts are loaded.
- API data is inserted with `textContent` and DOM properties only. A test fails if `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval(` appear in `js/`.
- Error messages and console logs never include tokens, the Client Secret, or the password.
- The repository contains no Client Secret, AWS keys, or tokens. The only password in it is the demo password described in [Security notes](#security-notes). `.gitignore` is a safety net for local credential files and `node_modules/`. Never commit credentials; see [Accepted trade-off](#accepted-trade-off-non-app-files-may-be-public).

Use a shared or public computer only if you clear settings and close the tab afterwards.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Banner or Test connection says the browser could not reach the API, and shows the app's origin | API Gateway doesn't return CORS headers for this origin, or doesn't allow the `Authorization` header. Gateway error responses (4xx/5xx, such as an authorizer 401) without CORS headers also look like network failures | The demo backend allows every origin. For another backend, its owner enables CORS for the shown origin on the API resources and on the gateway responses for 4xx and 5xx, then redeploys the stage. See [Enabling CORS for a REST API resource](https://docs.aws.amazon.com/apigateway/latest/developerguide/how-to-cors.html) |
| Sign-in says the app client doesn't allow username/password sign-in | `ALLOW_USER_PASSWORD_AUTH` isn't enabled on the app client | Backend owner enables that auth flow on the app client. See [InitiateAuth](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html) |
| Sign-in says the Client Secret doesn't match the Client ID | A Client Secret is set but doesn't match the app client, or the app client has no secret | For the demo backend, clear the Client Secret field. Otherwise re-enter the Client ID and Client Secret. See [Computing secret hash values](https://docs.aws.amazon.com/cognito/latest/developerguide/signing-up-users-in-your-app.html#cognito-user-pools-computing-secret-hash) |
| Test connection says the API rejected both the ID token and the access token (401) | The API authorizer uses a different user pool or app client, or requires scopes the token doesn't have | Check the Client ID and region. If they're right, ask the backend owner which token the authorizer expects |
| Sign-in says it needs `NEW_PASSWORD_REQUIRED` or an MFA challenge, which isn't supported | The user must set a new password or complete MFA | Complete the challenge outside this app (for example, the backend owner sets a permanent password), then sign in again. For the demo backend, run Deploy again to reset the default user's password |
| "Your session has expired. Sign in again." | Token renewal with the refresh token failed (refresh token expired or revoked) | Sign in again |
| Sign-in says it could not reach Cognito in a region, or Cognito reports the client or pool doesn't exist | Wrong Cognito region, or the stack was deleted | Set the region to the user pool's region in Settings (`ap-southeast-1` for the demo backend). After Delete all, deploy again and commit `js/config.js`, or clear settings |
| 403 banner | The signed-in user isn't authorized for that resource | Ask the backend owner about the user's permissions |
| Page is blank when opened as a file | ES modules don't load from `file://` | Serve the repository root as shown in [Run locally](#run-locally) |
| Script says the stack name must start with the prefix `vietvn-demo-` | `STACK_NAME` is set to a name without the required prefix | Unset `STACK_NAME` to use `vietvn-demo-hr-api`, or use a name that starts with `vietvn-demo-` |
| Deploy says the artifact bucket name is longer than 63 characters, or isn't a valid S3 bucket name | The bucket name `${STACK_NAME}-artifacts-${ACCOUNT_ID}-${AWS_REGION}` is too long, or `STACK_NAME` has uppercase letters or other characters S3 doesn't allow | Use a shorter `STACK_NAME` with only lowercase letters, digits, and hyphens |
| Script says AWS credentials are missing or invalid | `aws sts get-caller-identity` failed: no credentials, an expired SSO session, or the wrong `AWS_PROFILE` | Run `aws configure` or `aws sso login`, check `AWS_PROFILE`, then run the script again |

## Repository root

The root contains `.gitignore`, `README.md`, `amplify.yml`, `api-schema.json`, `index.html`, `package.json`, and the `css/`, `infra/`, `js/`, `tests/`, and `.kiro/` directories. `amplify.yml` is the existing Amplify Hosting build spec, kept unchanged, and described in [Option B](#option-b-git-connected-deploy). `node_modules/` is git-ignored. Don't add other files at the root. New backend files go under `infra/`, app files under `js/` or `css/`, and tests under `tests/`.
