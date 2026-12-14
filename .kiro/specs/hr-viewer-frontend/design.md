# Design Document: HR Viewer Frontend

## Overview

The HR Viewer is a static single-page app written in vanilla JavaScript ES modules, HTML, and CSS. It has no framework, no bundler, and no runtime dependencies. The browser talks directly to two AWS endpoints that already exist:

1. **Amazon Cognito user pool API** (`https://cognito-idp.{region}.amazonaws.com/`) for sign-in and token renewal, using `InitiateAuth` with `USER_PASSWORD_AUTH` and `REFRESH_TOKEN_AUTH`. Because the existing app client has a client secret, every call includes a `SECRET_HASH` computed in the browser.
2. **Amazon API Gateway** (`https://pyql7o0tf5.execute-api.us-west-2.amazonaws.com/prod/`, entered at runtime) for read-only `GET` calls with a Cognito Bearer token.

No backend, proxy, Cognito change, or API change is part of this design. Connection values are entered by the user at runtime and stored in the browser.

### Key design decisions

| Decision | Choice | Reason |
|---|---|---|
| Framework | Vanilla ES modules | Fastest path for a small read-only viewer; no build step on Amplify |
| Sign-in | In-app form + `InitiateAuth` `USER_PASSWORD_AUTH` | No callback URL needed on the existing app client (no Cognito changes allowed) |
| Client secret | Entered at runtime, stored in `localStorage` | Nothing secret in the repo or deployed files |
| Tokens | `sessionStorage` | Survive reload, cleared on sign-out and tab close |
| Token type | Try ID token, fall back to access token on 401, remember result | API authorizer token type is unknown |
| Response shapes | Inferred at runtime | Only `/employees` list declares a shape in `api-schema.json` |
| Rendering | DOM APIs + `textContent` only | Prevents XSS from API data |
| CSP | `<meta>` tag in `index.html` | Works on any static host without hosting-level header config |
| Tests | Node built-in test runner (`node:test`), no packages | Zero installs; pure modules are testable in Node |

### Security notice (accepted risk)

The client secret, ID token, access token, and refresh token are readable by anyone with access to the browser profile and by any script running on the page. This was accepted for this workshop app. Mitigations: no third-party code, strict CSP, `textContent`-only rendering, no secrets in logs, and tokens in `sessionStorage` instead of `localStorage`. Real credentials are never committed or placed in deployed files; `.gitignore` lists `api-details.txt` and `node_modules/` as a safety net.

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Browser (static files from Amplify Hosting)"]
    APP[app.js<br/>view router]
    CFG[config.js<br/>localStorage]
    AUTH[auth.js<br/>sessionStorage]
    API[api.js<br/>fetch wrapper]
    UI[ui/*<br/>tabs, table, modal, banner, balance]
    LOGIC[entities.js / normalize.js<br/>diff.js / format.js / collection.js]
  end
  COG[(Cognito IdP<br/>us-west-2)]
  APIGW[(API Gateway /prod)]

  APP --> CFG
  APP --> AUTH
  APP --> UI
  UI --> API
  UI --> LOGIC
  API --> AUTH
  AUTH -- InitiateAuth --> COG
  API -- GET + Bearer --> APIGW
```

### View states

```mermaid
stateDiagram-v2
  [*] --> Settings: no settings stored
  [*] --> SignIn: settings stored, no session
  [*] --> Main: settings + session stored
  Settings --> SignIn: save
  SignIn --> Main: sign-in success
  Main --> SignIn: sign out / renewal failed
  Main --> Settings: open settings
  Settings --> Main: cancel (session still valid)
  Settings --> SignIn: save changed values (session cleared)
  Settings --> Settings: clear settings
```

### Sequence: sign in

```mermaid
sequenceDiagram
  participant U as User
  participant A as auth.js
  participant C as Cognito IdP
  U->>A: username, password
  A->>A: SECRET_HASH = B64(HMAC_SHA256(secret, username + clientId))
  A->>C: POST / X-Amz-Target: ...InitiateAuth<br/>{AuthFlow: USER_PASSWORD_AUTH, ClientId, AuthParameters}
  alt AuthenticationResult
    C-->>A: IdToken, AccessToken, RefreshToken, ExpiresIn
    A->>A: save Session to sessionStorage
  else ChallengeName
    C-->>A: challenge
    A-->>U: "challenge not supported"
  else error
    C-->>A: __type + message
    A-->>U: mapped error message
  end
```

### Sequence: authorized GET with token fallback and renewal

```mermaid
sequenceDiagram
  participant V as View
  participant P as api.js
  participant A as auth.js
  participant G as API Gateway
  V->>P: apiGet(path, query)
  P->>A: getToken(preferredType)
  alt token expires within 60 s
    A->>A: renew via REFRESH_TOKEN_AUTH
  end
  P->>G: GET path, Authorization: Bearer <preferred>
  alt 200
    G-->>P: JSON
    P->>P: remember preferredType
  else 401
    P->>G: retry once with other token type
    alt 200
      P->>P: remember other type
    else 401
      P-->>V: ApiError(kind=unauthorized)
    end
  end
  P-->>V: parsed JSON
```

### Sequence: refresh a tab

```mermaid
sequenceDiagram
  participant U as User
  participant T as tab view
  participant P as api.js
  participant D as diff.js
  U->>T: click Refresh
  T->>T: disable button, show spinner, keep rows
  T->>P: apiGet(entity.listPath)
  P-->>T: response
  T->>T: items = extractList(response)
  T->>D: diffItems(oldItems, newItems, idField)
  D-->>T: {added:Set, updated:Set}
  T->>T: store items + marks, set lastUpdated, re-render (filter kept)
```

## Components and Interfaces

### File layout

```
/                             # repository root = Amplify artifact directory (deployed as site root)
  index.html                  # shell, CSP meta, <script type="module" src="js/app.js">
  package.json                # {"type":"module","private":true} so Node tests load js/ as ESM
  css/styles.css
  js/
    app.js                    # bootstrap + view router
    config.js                 # Settings storage and validation
    auth.js                   # Cognito InitiateAuth, SECRET_HASH, Session storage, JWT decode
    api.js                    # apiGet, ApiError, token fallback
    entities.js               # Entity registry
    normalize.js              # extractList, detectIdField, deriveColumns, unwrapDetail
    format.js                 # formatValue, humanizeKey, badgeTone
    collection.js             # filterRows, paginate
    diff.js                   # diffItems
    dom.js                    # el() helper (textContent only), clear(), focus trap helper
    ui/
      banner.js               # dismissible error banner
      settings-view.js
      signin-view.js
      main-view.js            # header, tab bar, tab panels, per-tab state
      table.js                # entity table, filter, pagination, load more, badges
      modal.js                # detail dialog
      balance.js              # time-off balance panel
tests/                        # Node tests; not part of the app, but reachable when the root is published
  *.test.mjs
.kiro/                        # specs; not part of the app, but reachable when the root is published
api-schema.json              # API contract; not part of the app
.gitignore                    # contains api-details.txt and node_modules/ (safety net)
README.md
```

The `web/` directory no longer exists. Connection values are never stored in any file in this tree.

### `config.js`

```js
export const SETTINGS_KEY = 'hrviewer.settings';
export const TOKEN_TYPE_KEY = 'hrviewer.tokenType';

/** @returns {Settings|null} */
export function loadSettings(storage = localStorage) {}
/** Normalizes and saves. Throws if invalid. */
export function saveSettings(settings, storage = localStorage) {}
export function clearSettings(storage = localStorage) {}
/** @returns {{valid:boolean, errors: Partial<Record<keyof Settings,string>>, value: Settings}} */
export function validateSettings(input) {}
/** 'https://x.execute-api.us-west-2.amazonaws.com/prod' -> 'us-west-2' or null */
export function regionFromUrl(url) {}
export function normalizeBaseUrl(url) {}   // trims, ensures exactly one trailing '/'
```

Validation rules:
- `apiBaseUrl`: parses with `new URL()`, protocol `https:`.
- `region`: `/^[a-z]{2}(-gov)?-[a-z]+-\d$/`.
- `clientId`, `clientSecret`: non-empty after trim.

### `auth.js`

```js
export const SESSION_KEY = 'hrviewer.session';

export async function secretHash(clientSecret, username, clientId) {}  // Web Crypto HMAC-SHA256 -> base64
export function decodeJwt(token) {}           // base64url payload -> object, no signature check (display/expiry only)
export async function signIn(settings, username, password, fetchFn = fetch) {}  // -> Session, throws AuthError
export async function renewSession(settings, session, fetchFn = fetch) {}       // REFRESH_TOKEN_AUTH -> Session
export function loadSession(storage = sessionStorage) {}
export function saveSession(session, storage = sessionStorage) {}
export function clearSession(storage = sessionStorage) {}
export function isExpiring(token, nowMs = Date.now(), skewSec = 60) {}
export function displayName(session) {}       // email claim, else cognito:username
export class AuthError extends Error { /* code, userMessage */ }
```

Cognito request shape (per the [InitiateAuth API reference](https://docs.aws.amazon.com/cognito-user-identity-pools/latest/APIReference/API_InitiateAuth.html)):

```
POST https://cognito-idp.{region}.amazonaws.com/
Content-Type: application/x-amz-json-1.1
X-Amz-Target: AWSCognitoIdentityProviderService.InitiateAuth

{ "AuthFlow": "USER_PASSWORD_AUTH",
  "ClientId": "<clientId>",
  "AuthParameters": { "USERNAME": "...", "PASSWORD": "...", "SECRET_HASH": "..." } }
```

Renewal uses `"AuthFlow": "REFRESH_TOKEN_AUTH"` with `REFRESH_TOKEN` and `SECRET_HASH`. Per the [secret hash guide](https://docs.aws.amazon.com/cognito/latest/developerguide/signing-up-users-in-your-app.html#cognito-user-pools-computing-secret-hash), the username in that hash must be the Cognito username, which is the `sub` when the pool signs users in by email. The app uses the access token `username` claim, then the ID token `cognito:username`, then `sub`. The renewal response has no new refresh token, so the existing one is kept.

Error mapping (`__type` from the Cognito JSON error body):

| Cognito error | User message |
|---|---|
| `NotAuthorizedException` containing "USER_PASSWORD_AUTH" or "flow not enabled" | The existing app client doesn't allow username/password sign-in. Ask the backend owner to enable `ALLOW_USER_PASSWORD_AUTH`. |
| `NotAuthorizedException` containing "secret hash" | Client Secret doesn't match the Client ID. Check Settings. |
| `NotAuthorizedException` (other) | Cognito message (for example, "Incorrect username or password.") |
| `UserNotFoundException` | Incorrect username or password. |
| `PasswordResetRequiredException` | Password reset required; not supported in this app. |
| `InvalidParameterException`, `ResourceNotFoundException` | Cognito message + "Check Client ID, Client Secret and region in Settings." |
| `TooManyRequestsException` | Too many attempts. Wait and try again. |
| Network failure | Could not reach Cognito in region `{region}`. Check the region. |
| `ChallengeName` present | Sign-in needs `{ChallengeName}`, which this app doesn't support. |

### `api.js`

```js
export class ApiError extends Error {
  // kind: 'network' | 'unauthorized' | 'forbidden' | 'not_found' | 'server' | 'http' | 'parse'
  // status?: number, path: string, bodyMessage?: string
}
/**
 * @param {string} path  relative, no leading slash required (e.g. 'employees')
 * @param {Record<string,string|number|undefined>} [query]
 * @returns {Promise<any>} parsed JSON
 */
export async function apiGet(path, query, deps = { fetchFn: fetch, getSettings, getSession, renew, storage: localStorage, onSessionExpired }) {}
export function buildUrl(baseUrl, path, query) {}   // new URL(path.replace(/^\//,''), baseUrl) + URLSearchParams, skip undefined
export function pathFor(template, params) {}        // '/employees/{employee_id}' + {employee_id:'a/b'} -> 'employees/a%2Fb'
```

Behavior:
1. Pick `preferred = storage[TOKEN_TYPE_KEY] ?? 'id'`.
2. If that token is expiring, call `renew`. If renewal throws, call `onSessionExpired()` and throw `ApiError(kind='unauthorized')`.
3. `fetch(url, { method: 'GET', headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' } })`. Requests send no custom headers beyond these, to keep the CORS preflight minimal.
4. On 401, retry once with the other type. On success, store the working type.
5. If both return 401: try one renewal and one more request with the preferred type; if that fails, call `onSessionExpired()`.
6. `fetch` rejection (TypeError) → `ApiError(kind='network')`.
7. Non-2xx → `ApiError` with kind from status, `bodyMessage` from JSON `message`/`Message`/`error` if present.
8. 2xx with non-JSON body → `ApiError(kind='parse')` with the first 200 characters.

### `entities.js`

```js
/** @type {EntityDef[]} */
export const ENTITIES = [
  { key: 'employees', label: 'Employees', singular: 'Employee',
    listPath: '/employees', detailPath: '/employees/{employee_id}', idParam: 'employee_id',
    listKey: 'employees', preferredColumns: ['first_name','last_name','email','department','position'],
    paginated: true },
  { key: 'job-listings', label: 'Job listings', singular: 'Job listing',
    listPath: '/job-listings', detailPath: '/job-listings/{job_id}', idParam: 'job_id',
    listKey: 'job_listings', preferredColumns: ['title','department','location','status'] },
  { key: 'time-off', label: 'Time off', singular: 'Time-off request',
    listPath: '/time-off', detailPath: '/time-off/{request_id}', idParam: 'request_id',
    listKey: 'requests', preferredColumns: ['employee_id','type','start_date','end_date','status'],
    balancePath: '/time-off/balance' },
  { key: 'tickets', label: 'Tickets', singular: 'Ticket',
    listPath: '/tickets', detailPath: '/tickets/{ticket_id}', idParam: 'ticket_id',
    listKey: 'tickets', preferredColumns: ['title','category','priority','status','created_at'] },
  { key: 'emails', label: 'Emails', singular: 'Email',
    listPath: '/emails', detailPath: '/emails/{message_id}', idParam: 'message_id',
    listKey: 'emails', preferredColumns: ['subject','from','to','date','sent_at'] },
  { key: 'calendar', label: 'Calendar', singular: 'Event',
    listPath: '/calendar/events', detailPath: '/calendar/events/{event_id}', idParam: 'event_id',
    listKey: 'events', preferredColumns: ['title','start_time','end_time','location'] },
];
export function entityByKey(key) {}  // falls back to ENTITIES[0]
```

`listKey` values other than `employees` are guesses. `extractList` falls back to inference, so a wrong guess only costs one lookup.

### `normalize.js`

```js
export function extractList(response, listKey) {}     // -> {items: object[] | null, nextToken?: string, totalCount?: number}
export function detectIdField(items, idParam) {}      // -> string | null (checks first item, then any item)
export function deriveColumns(items, idField, preferred, max = 7) {} // -> string[]
export function unwrapDetail(response) {}             // {x:{...}} with exactly one object-valued key -> inner object
export function flattenForDisplay(obj) {}             // -> [{key, label, kind:'scalar'|'objectArray'|'object'|'scalarArray', value}]
```

`extractList` order: `response[listKey]` if it's an array → `response` if it's an array → first top-level array value → `null`. `nextToken` is read from `next_token` or `nextToken`. `totalCount` is read from `total_count`.

`deriveColumns`: `[idField, ...preferred ∩ keys, ...remaining keys in first-seen order]`, excluding keys whose values are objects in every item, truncated to `max`.

### `format.js`

```js
export function humanizeKey(key) {}     // 'start_date' -> 'Start date', 'employeeId' -> 'Employee id'
export function formatValue(value, { forTable = true } = {}) {} // -> string
export function badgeTone(field, value) {}  // -> 'green'|'orange'|'red'|'gray'|null (null when field isn't status/priority/type)
```

- Date-time: matches `/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/` and parses → `toLocaleString()`.
- Date-only: `/^\d{4}-\d{2}-\d{2}$/` → format the parts with `Intl.DateTimeFormat` using `timeZone: 'UTC'`, so the day never shifts.
- Badge values are compared lowercase with spaces and hyphens converted to `_`.

### `collection.js` and `diff.js`

```js
export function filterRows(items, columns, text) {}   // case-insensitive match on formatValue(cell)
export function paginate(items, page, pageSize = 20) {} // -> {pageItems, page, pageCount} (page clamped to 1..pageCount)
export function diffItems(oldItems, newItems, idField) {} // -> {added:Set<string>, updated:Set<string>}
export function stableStringify(value) {}             // sorted keys, used for change detection
```

The first load of a tab produces no marks. Items without an ID are skipped in the diff.

### UI modules

- **`dom.js`**: `el(tag, attrs, ...children)` creates elements; string children become text nodes; attributes are set with `setAttribute` / properties. Event handlers are passed as `on: {click: fn}`. No HTML string APIs exist in the codebase.
- **`settings-view.js`**: the form, region pre-fill on Base URL `input`, show/hide secret, Save, Cancel (only when settings exist), Clear settings (with `confirm()`), Test connection (only when a session exists), security notice.
- **`signin-view.js`**: username, password, submit, error area, loading state. The password field value is cleared after each attempt.
- **`main-view.js`**: header (title, user, Settings, Sign out), tab bar, one panel per entity, per-tab `TabState`. Listens to `hashchange`.
- **`table.js`**: panel header (label, count, Last updated, Refresh), filter input, table, pagination, Load more (Employees), "View raw response" for no-array responses, row badges "New"/"Updated".
- **`modal.js`**: a `<dialog>` element opened with `showModal()`, which gives native focus containment and Escape handling; the backdrop click is detected by `event.target === dialog`. Restores focus to the opener on `close`. Shows the spinner, then the label/value grid, nested tables, nested groups, and the `<details>` Raw JSON section (`<pre>` with `textContent = JSON.stringify(obj, null, 2)`).
- **`balance.js`**: summary cards for scalar values; grouped cards for nested objects; its own error area.
- **`banner.js`**: `showError(apiError)` and `dismiss()`; one banner at a time, newest replaces older.

### `index.html` CSP

```html
<meta http-equiv="Content-Security-Policy"
  content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:;
           font-src 'self'; connect-src 'self' https://*.amazonaws.com;
           object-src 'none'; base-uri 'none'; form-action 'self'">
```

No inline scripts or inline `style` attributes are used. Visibility changes use the `hidden` property or CSS classes.

## Data Models

```ts
// localStorage['hrviewer.settings']
interface Settings {
  apiBaseUrl: string;    // 'https://pyql7o0tf5.execute-api.us-west-2.amazonaws.com/prod/'
  region: string;        // 'us-west-2'
  clientId: string;
  clientSecret: string;
}

// localStorage['hrviewer.tokenType']
type TokenType = 'id' | 'access';

// sessionStorage['hrviewer.session']
interface Session {
  idToken: string;
  accessToken: string;
  refreshToken: string;
  idExp: number;         // epoch seconds, from JWT exp
  accessExp: number;
  username: string;      // Cognito username for SECRET_HASH on renewal
  displayName: string;   // email or username
}

interface EntityDef {
  key: string; label: string; singular: string;
  listPath: string; detailPath: string; idParam: string;
  listKey?: string; preferredColumns: string[];
  paginated?: boolean; balancePath?: string;
}

// in memory only, one per entity
interface TabState {
  loaded: boolean;
  loading: boolean;
  items: object[];
  rawResponse: unknown;        // for "View raw response"
  idField: string | null;
  columns: string[];
  nextToken?: string;
  totalCount?: number;
  marks: { added: Set<string>; updated: Set<string> };
  lastUpdated?: Date;
  filter: string;
  page: number;
  balance?: { data?: unknown; error?: ApiError };
}
```

## Error Handling

| Situation | Where shown | Behavior |
|---|---|---|
| Invalid settings | Inline per field | Not saved |
| Cognito sign-in errors | Sign-in screen | Mapped message (see `auth.js` table) |
| Unsupported challenge | Sign-in screen | No session stored |
| 401 on both token types, renewal fails | Sign-in screen | Session cleared, "Your session has expired. Sign in again." |
| 403 / 404 / 5xx / parse on list | Top banner | Previous rows kept |
| Network / CORS on list | Top banner | "Could not reach the API from `{origin}`. API Gateway may not allow CORS for this origin." |
| Error on detail | Inside modal | Modal stays open |
| Error on balance | Inside balance panel | Table still shown |
| Test connection | Settings screen | Result with status and token type |

Logging: `console.error` is called with `ApiError.kind`, `status`, and `path` only. Request headers, tokens, settings, and passwords are never logged.

## Testing Strategy

- **Runner:** Node's built-in `node:test` and `node:assert/strict` (Node 20 or later; Node 26 is installed locally). No npm packages.
- **Command:** `node --test "tests/*.test.mjs"` from the repository root (verified on Node 26; passing the bare directory `tests/` does not work). The root `package.json` sets `"type": "module"` so the test files can import `../js/*.js`.
- **Unit-tested pure modules:** `config.js`, `auth.js` (with Web Crypto from `globalThis.crypto`, which Node provides), `api.js` (with injected `fetchFn`, storage, and session stubs), `normalize.js`, `format.js`, `collection.js`, `diff.js`, `entities.js`.
- **Known vector for `secretHash`:** generated once with the command from the AWS docs, using dummy values only (never the real secret):
  `echo -n "testuserclient123" | openssl dgst -sha256 -hmac "secret456" -binary | openssl enc -base64`
- **Storage stub:** a small in-memory object with `getItem`, `setItem`, `removeItem`.
- **UI modules:** verified manually in the browser using the demo steps in `tasks.md`. No DOM test framework is added.
- **Security check:** a test reads every file under `js/` and fails if it finds `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval(`.
- **End-to-end check (manual):** against the real API with a test user, typing the connection values and credentials by hand into the Settings and Sign-in screens. No credentials file is part of the project.

## Deployment

Amplify Hosting, static, no build. The app lives at the repository root, so a Git-connected deployment publishes the whole root. The `web/` directory no longer exists.

- **Manual deploy:** upload only the app files `index.html`, `css/`, and `js/` (zip them so `index.html` is at the top level of the archive) in the Amplify console with "Deploy without Git". Do not upload the whole repository. `package.json` is not needed in the upload.
- **Git deploy:** connect the repository, and in the console's build settings use a build spec with no build commands and `artifacts.baseDirectory: /` (the repository root), `files: ['**/*']`. The build spec is kept in the Amplify console, not in the repository, so the root stays clean.

### Accepted trade-off: non-app files are publicly reachable

With a Git-connected deployment, the published site contains every committed file in the root, so `tests/`, `.kiro/`, `api-schema.json`, `README.md`, and `node_modules/` (if it were ever committed; it is git-ignored) can be fetched by anyone who knows the URL. This is accepted and documented in `README.md` because none of these files contains a secret: credentials are only typed into the browser at runtime, `api-details.txt` is kept outside the repository and listed in `.gitignore`, and the API contract in `api-schema.json` is not confidential. A manual upload of `index.html`, `css/`, and `js/` avoids the exposure.

After the first deploy, open `https://<branch>.<app-id>.amplifyapp.com`, enter the connection settings by hand, sign in, and run Test connection. If it reports a CORS failure, the API Gateway owner must allow that origin; the frontend cannot fix it.
