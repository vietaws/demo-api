# HR Viewer

HR Viewer is a read-only web frontend for the existing **Workshop HR System API**. That API is an Amazon API Gateway REST API (`prod` stage, `us-west-2`) protected by an Amazon Cognito user pool, and its contract is in [`api-schema.json`](api-schema.json).

The app shows each entity (employees, job listings, time off, tickets, emails, calendar events) as a tab with a table. Clicking an ID opens a detail popup. Each tab has a manual Refresh button that marks new and updated rows.

It is plain HTML, CSS, and JavaScript ES modules. There is no framework, no bundler, no build step, and no runtime dependency. The browser calls Cognito and API Gateway directly.

## Scope

This repository is **frontend only**. It creates or changes no API Gateway, Cognito, or other backend resource, and it has no proxy or server code. The app uses only `GET` requests.

The app depends on two backend settings it cannot change:

| Dependency | Why | What happens if it's missing |
|---|---|---|
| The Cognito app client allows `ALLOW_USER_PASSWORD_AUTH` | The app signs in with `InitiateAuth` and `USER_PASSWORD_AUTH` | The Sign-in screen says username/password sign-in isn't enabled |
| API Gateway returns CORS headers that allow the app's origin and the `Authorization` header, including on gateway error responses (4xx/5xx) | The browser calls the API from a different origin | Requests fail with a network banner that shows the app's origin |

If either is missing, ask the backend owner to fix it.

## Project layout

The app files are at the repository root.

```
index.html              Page shell and Content-Security-Policy <meta> tag
package.json            {"private":true,"type":"module"} so Node tests can import js/ as ES modules
css/styles.css          AWS-style colors, layout, badges, dialog
js/
  app.js                Startup and view routing (Settings, Sign-in, Main)
  config.js             Settings validation and localStorage
  auth.js               Cognito sign-in and renewal, SECRET_HASH, session in sessionStorage
  api.js                Authorized GET with ID/access token fallback and error mapping
  entities.js           The six entity tabs and their paths
  normalize.js          Finds the list, ID field, and columns in unknown response shapes
  format.js             Dates, summaries, labels, status badge colors
  collection.js         Client-side filter and pagination
  diff.js               New/Updated detection on Refresh
  dom.js                Element helper (text nodes only, no HTML strings)
  ui/                   Settings, Sign-in, Main view, table, detail modal, balance panel, error banner
tests/                  Node unit tests (not part of the app)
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

The API Gateway CORS settings must allow the local origin (for example `http://localhost:8080`) for API calls to work.

## Run tests

From the repository root, with Node.js 20 or later (no `npm install` needed):

```bash
node --test "tests/*.test.mjs"
```

Keep the quotes. Passing the bare `tests/` directory doesn't work.

## Deploy to AWS Amplify Hosting

Amplify serves the app files as static files from the repository root. Pick one method.

### Option A: Manual deploy (no Git)

Upload only the app files: `index.html`, `css/`, and `js/`. Don't upload the whole repository. `package.json` isn't needed.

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
2. Open **Hosting** > **Build settings**, choose **Edit** in **App build specification**, and paste:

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

   There are no build commands. Nothing is installed or built. `baseDirectory: /` publishes the repository root as the site root.
3. Save and deploy.

The build spec lives in the Amplify console, not in an `amplify.yml` file, to keep the repository root clean. Amplify uses the console build spec for every branch that has no `amplify.yml` in the repository.

Sources: [Editing the build specification](https://docs.aws.amazon.com/amplify/hosting/userguide/edit-build-settings.html), [Build specification reference](https://docs.aws.amazon.com/amplify/hosting/userguide/yml-specification-syntax.html).

### Accepted trade-off: non-app files may be public

With the Git-connected deploy, the published site contains every committed file in the root. Anyone who knows the URL can fetch `tests/`, `.kiro/`, `api-schema.json`, and `README.md`. `node_modules/` is git-ignored, but it would be reachable too if it were ever committed. This is accepted because none of these files contains a secret. Credentials are only typed into the browser at run time.

Never commit credentials (Client ID, Client Secret, usernames, passwords, or tokens) to this repository, including in tests, specs, or notes. Anything committed to the root can be published. The manual deploy (Option A) uploads only the app files, so it avoids this exposure.

### After the first deploy

Open `https://<branch>.<app-id>.amplifyapp.com`, complete the first-run settings below, and run **Test connection**. If it reports a CORS failure, the API Gateway owner must allow that origin. The app works from any origin, including `http://localhost` and the Amplify domain, as long as CORS allows it.

## First-run settings

No connection values are in the code or the deployed files. On first load the app shows the Settings screen. Type each value by hand, using the values from the backend owner:

| Settings field | What to enter |
|---|---|
| API Base URL | The API Gateway invoke URL including the stage, for example `https://<api-id>.execute-api.us-west-2.amazonaws.com/prod/` |
| Cognito region | Filled in automatically from the Base URL. Check that it matches the region of the user pool (`us-west-2`) |
| Client ID | The Cognito app client ID |
| Client Secret | The Cognito app client secret |

Then:

1. Choose **Save**. The Sign-in screen opens.
2. Sign in with your username and password. The password is never stored.
3. Open **Settings** in the header and choose **Test connection**. It calls `GET /employees?limit=1` and reports which token type (ID or access) the API accepted.

Saving changed settings signs you out. **Clear settings** removes the settings, the session, and cached data. Signing out or reloading keeps the settings.

## Security notice

The app stores secrets in this browser:

- The Client Secret and the remembered token type are in `localStorage`. They stay until you choose Clear settings.
- The ID, access, and refresh tokens are in `sessionStorage`. They are removed on sign-out or when the tab closes.

Anyone with access to the browser profile, and any script running on the page, can read these values. This risk was accepted for this workshop app. The app reduces it as follows:

- A Content-Security-Policy `<meta>` tag allows scripts, styles, images, and fonts from the app's own origin only, and network calls only to the app's origin and `https://*.amazonaws.com`.
- No third-party scripts, styles, or fonts are loaded.
- API data is inserted with `textContent` and DOM properties only. A test fails if `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval(` appear in `js/`.
- Error messages and console logs never include tokens, the Client Secret, or the password.
- The repository contains no real credentials. `.gitignore` is a safety net for local credential files and `node_modules/`. Never commit credentials; see [Accepted trade-off](#accepted-trade-off-non-app-files-may-be-public).

Use a shared or public computer only if you clear settings and close the tab afterwards.

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Banner or Test connection says the browser could not reach the API, and shows the app's origin | API Gateway doesn't return CORS headers for this origin, or doesn't allow the `Authorization` header. Gateway error responses (4xx/5xx, such as an authorizer 401) without CORS headers also look like network failures | Backend owner enables CORS for the shown origin on the API resources and on the gateway responses for 4xx and 5xx, then redeploys the stage. See [Enabling CORS for a REST API resource](https://docs.aws.amazon.com/apigateway/latest/developerguide/how-to-cors.html) |
| Sign-in says the app client doesn't allow username/password sign-in | `ALLOW_USER_PASSWORD_AUTH` isn't enabled on the app client | Backend owner enables that auth flow on the existing app client. See [InitiateAuth](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html) |
| Sign-in says the Client Secret doesn't match the Client ID | Wrong or mistyped Client ID or Client Secret, so the `SECRET_HASH` is wrong | Re-enter both values in Settings. See [Computing secret hash values](https://docs.aws.amazon.com/cognito/latest/developerguide/signing-up-users-in-your-app.html#cognito-user-pools-computing-secret-hash) |
| Test connection says the API rejected both the ID token and the access token (401) | The API authorizer uses a different user pool or app client, or requires scopes the token doesn't have | Check the Client ID and region. If they're right, ask the backend owner which token the authorizer expects |
| Sign-in says it needs `NEW_PASSWORD_REQUIRED` or an MFA challenge, which isn't supported | The test user must set a new password or complete MFA | Complete the challenge outside this app (for example, backend owner sets a permanent password), then sign in again |
| "Your session has expired. Sign in again." | Token renewal with the refresh token failed (refresh token expired or revoked) | Sign in again |
| Sign-in says it could not reach Cognito in a region, or Cognito reports the client or pool doesn't exist | Wrong Cognito region | Set the region to `us-west-2` in Settings |
| 403 banner | The signed-in user isn't authorized for that resource | Ask the backend owner about the user's permissions |
| Page is blank when opened as a file | ES modules don't load from `file://` | Serve the repository root as shown in [Run locally](#run-locally) |

## Repository root

The root contains only `index.html`, `package.json`, `README.md`, `.gitignore`, `api-schema.json`, and the `css/`, `js/`, `tests/`, and `.kiro/` directories. `node_modules/` is git-ignored. Don't add other files at the root.
