# Implementation Plan

Frontend only. Do not create or modify any backend, API Gateway, or Cognito resource. Never copy real credentials (Client ID, Client Secret, username, password, tokens) into any file in the repository. Run tests with `node --test "tests/*.test.mjs"` from the repository root.

- [x] 1. Project skeleton, styling, and test harness
  - Create `index.html` with the CSP `<meta>` tag from design.md, a `<header>`, a `<div id="banner">`, a `<main id="view">`, and `<script type="module" src="js/app.js">`.
  - Create `css/styles.css` with CSS variables for the AWS palette (`#232F3E`, `#FF9900`, `#F2F3F3`, white panels), system font stack, focus ring, badge colors (green/orange/red/gray), responsive table wrapper with horizontal scroll, and `<dialog>` styles.
  - Create `package.json` with `{"private": true, "type": "module"}`.
  - Create `js/dom.js` with `el()` and `clear()` (text nodes only, no HTML string APIs).
  - Create `js/app.js` that renders a placeholder view.
  - Create `.gitignore` at the repository root containing `api-details.txt` and `node_modules/` as a safety net.
  - Create `tests/security.test.mjs` that scans every file under `js/` and fails on `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval(`.
  - Demo: serve the repository root with any static server (for example `npx serve .`) and see the styled header; tests pass.
  - _Requirements: 15.1, 15.2, 15.3, 15.5, 16.1, 16.2, 16.3, 16.4, 16.5, 17.1, 17.5_

- [x] 2. Settings storage and validation
  - [x] 2.1 Implement `js/config.js`
    - `loadSettings`, `saveSettings`, `clearSettings`, `validateSettings`, `regionFromUrl`, `normalizeBaseUrl`, plus `SETTINGS_KEY` and `TOKEN_TYPE_KEY`, with storage injectable for tests.
    - _Requirements: 1.3, 1.4, 1.5, 1.6, 2.5_
  - [x] 2.2 Write `tests/config.test.mjs`
    - Valid and invalid URL, region, and empty fields; `regionFromUrl` for the API Gateway URL; trailing slash normalization (`/prod`, `/prod/`, `/prod//`); save/load/clear round trip with an in-memory storage stub.
    - _Requirements: 1.3, 1.4, 1.5, 1.6_

- [x] 3. Settings screen and view routing
  - [x] 3.1 Implement `js/ui/settings-view.js`
    - Fields: API Base URL, Cognito region (pre-filled from URL), Client ID, Client Secret (masked, show/hide toggle).
    - Inline validation messages; Save; Cancel (only when settings already exist); Clear settings with confirmation; security notice text.
    - Leave a placeholder area for Test connection (wired in task 6).
    - _Requirements: 1.1, 1.2, 1.3, 1.5, 1.7, 2.2, 2.4, 15.4_
  - [x] 3.2 Implement routing in `js/app.js`
    - No settings → Settings; settings but no session → Sign-in placeholder; both → Main placeholder.
    - Saving changed settings clears session, token type, and cached data, then shows Sign-in. Clearing settings shows first-run Settings.
    - Header shows the Settings button after first-run configuration.
    - Demo: first visit shows Settings; save and reload skips it; edit and clear work.
    - _Requirements: 1.1, 2.1, 2.3, 2.4, 2.5_

- [x] 4. Cognito authentication module
  - [x] 4.1 Implement `js/auth.js`
    - `secretHash` with Web Crypto HMAC-SHA256 → base64; `decodeJwt` (base64url); `signIn` with `USER_PASSWORD_AUTH`; `renewSession` with `REFRESH_TOKEN_AUTH` (keeps the existing refresh token; hash username from access token `username`, then `cognito:username`, then `sub`); session load/save/clear in `sessionStorage`; `isExpiring`; `displayName`; `AuthError` with the error mapping table from design.md, including challenge handling.
    - `fetchFn` and storage are injectable. Never log tokens, secret, or password.
    - _Requirements: 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 4.9, 5.1, 5.3, 6.6, 14.4_
  - [x] 4.2 Write `tests/auth.test.mjs`
    - `secretHash` equals the vector from `echo -n "testuserclient123" | openssl dgst -sha256 -hmac "secret456" -binary | openssl enc -base64` (dummy values only).
    - `decodeJwt` on a hand-built unsigned token; `isExpiring` boundaries; `displayName` fallback.
    - `signIn` sends the correct URL, `X-Amz-Target`, `Content-Type`, and body; maps `AuthenticationResult` to a Session; maps `NotAuthorizedException` (bad password, flow not enabled, secret hash), `ChallengeName`, and network failure to the right `AuthError`.
    - `renewSession` uses the Cognito username for `SECRET_HASH` and keeps the old refresh token.
    - _Requirements: 4.2, 4.3, 4.5, 4.6, 4.7, 4.8, 6.6_

- [x] 5. Sign-in screen, session restore, and sign out
  - Implement `js/ui/signin-view.js`: username and password form, loading state with disabled button, inline errors, password field cleared after each attempt.
  - Wire into `app.js`: successful sign-in shows Main; reload with a stored session shows Main; header shows `displayName`; Sign out clears session and cached data, keeps settings, shows Sign-in.
  - Demo: sign in with the test user (typed in by hand); header shows the email; reload keeps the session; sign out returns to Sign-in with settings intact.
  - _Requirements: 4.1, 4.4, 4.5, 4.6, 4.7, 4.8, 4.9, 4.10, 5.2, 5.3, 5.4, 5.5_

- [x] 6. API client with token fallback and connection test
  - [x] 6.1 Implement `js/api.js`
    - `buildUrl`, `pathFor` (`encodeURIComponent` per parameter), `ApiError`, and `apiGet` with the behavior steps in design.md: preferred token type (default `id`), pre-request renewal when expiring, one retry with the other token type on 401, remember the working type, one renewal retry when both 401, `onSessionExpired` callback, network/HTTP/parse error mapping, GET only.
    - Dependencies are injectable.
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7, 6.8, 14.3, 14.4_
  - [x] 6.2 Write `tests/api.test.mjs`
    - `buildUrl` with and without query, skipped undefined values, base URL with `/prod/`; `pathFor` encodes `/` and spaces.
    - `apiGet`: 200 with ID token; 401 then 200 with access token stores `access`; stored `access` is tried first; both 401 → renewal → success; renewal failure calls `onSessionExpired`; `fetch` rejection → `kind: 'network'`; 403/404/500 kinds and `bodyMessage`; non-JSON 200 → `kind: 'parse'` with ≤200 chars.
    - _Requirements: 6.1–6.8, 14.3_
  - [x] 6.3 Wire Test connection into the Settings screen
    - Shown only when a session exists; calls `apiGet('employees', {limit: 1})`; shows success with token type, or 401/403/network messages from Requirement 3 including `location.origin`.
    - `onSessionExpired` in `app.js` clears the session and shows Sign-in with "Your session has expired. Sign in again."
    - Demo: Test connection reports a result against the real API.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 6.7_

- [x] 7. Checkpoint: authentication end to end
  - Run all tests. Against the real API: sign in, Test connection, reload, sign out. Record which token type worked and whether CORS passed. If `USER_PASSWORD_AUTH` or CORS fails, stop and report to the user (backend changes are out of scope).
  - _Requirements: 3, 4, 5, 6_

- [x] 8. Entity registry, response inference, and formatting
  - [x] 8.1 Implement `js/entities.js`
    - The 6 `EntityDef` entries from design.md and `entityByKey` with Employees fallback.
    - _Requirements: 7.1, 7.5_
  - [x] 8.2 Implement `js/normalize.js`
    - `extractList`, `detectIdField`, `deriveColumns` (max 7, ID first, preferred next, skip all-object keys), `unwrapDetail`, `flattenForDisplay`.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.6, 8.7, 9.4, 11.3, 11.4, 11.5, 11.7_
  - [x] 8.3 Implement `js/format.js`
    - `humanizeKey`, `formatValue` (date-time, date-only in UTC, string arrays, object summaries, empty → "-"), `badgeTone`.
    - _Requirements: 11.3, 13.1, 13.2, 13.3, 13.4, 13.5, 13.6_
  - [x] 8.4 Write `tests/normalize.test.mjs`, `tests/format.test.mjs`, and `tests/entities.test.mjs`
    - `{employees:[…], total_count, next_token}`, bare array, `{items:[…]}`, no array → `null`; ID detection by param, `id`, `*_id`, none; column order and limit; `unwrapDetail` single-key vs. multi-key; `flattenForDisplay` kinds.
    - Formatting for each value type; `2026-03-01` stays March 1 in any time zone (`TZ=America/Los_Angeles`); badge tones for each listed value, case and separator variants, and unrelated fields → `null`.
    - Registry has 6 entities in the required order with unique keys; unknown key falls back to Employees.
    - _Requirements: 7.1, 7.5, 8.1–8.7, 11.3–11.7, 13.1–13.6_

- [x] 9. Main screen with tabs and the entity table
  - Implement `js/ui/main-view.js`: header actions, accessible tab bar (`role="tablist"`, `role="tab"`, `aria-selected`, `aria-controls`, Left/Right/Home/End keys), one panel per entity, `TabState` per entity in memory, lazy first load, cache on revisit, URL hash sync with `hashchange`, unknown hash → Employees.
  - Implement `js/ui/table.js`: panel header with label and count (Employees: "loaded of total" when `total_count` exists), loading indicator, "No items found", "View raw response" when no array is found, ID cell as a link-style `<button>` with `data-id`, rows without ID rendered without link, cell badges via `badgeTone`.
  - Implement `js/ui/banner.js` and show list errors in it (status, path, body message).
  - Demo: all 6 tabs load real data; switching back to a tab makes no new request (check the Network panel); reload keeps the tab from the hash.
  - _Requirements: 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1–8.9, 13.6, 14.1_

- [x] 10. Filter, pagination, and Load more
  - [x] 10.1 Implement `js/collection.js`
    - `filterRows` (case-insensitive on formatted cell values) and `paginate` (20 per page, clamped).
    - _Requirements: 9.1, 9.2_
  - [x] 10.2 Write `tests/collection.test.mjs`
    - Match on any column, case-insensitivity, no matches; page counts for 0, 20, 21 items; clamping out-of-range pages.
    - _Requirements: 9.1, 9.2_
  - [x] 10.3 Add filter input, pagination controls, and Load more to `table.js`
    - Filter change resets to page 1. Load more (Employees only, shown when `next_token` exists) calls `apiGet('employees', {next_token})` and appends items.
    - Demo: filter and paging work on each tab; Load more appears only when the API returns `next_token`.
    - _Requirements: 9.1, 9.2, 9.3, 9.4, 9.5_

- [x] 11. Manual refresh with change highlighting
  - [x] 11.1 Implement `js/diff.js`
    - `stableStringify` and `diffItems` returning `added` and `updated` ID sets; items without ID ignored.
    - _Requirements: 10.4_
  - [x] 11.2 Write `tests/diff.test.mjs`
    - Added, updated, unchanged, removed items; key order does not count as a change; items without ID ignored.
    - _Requirements: 10.4, 10.5_
  - [x] 11.3 Add Refresh to each tab panel
    - Refresh reloads only the active tab (Employees: first page again, clearing appended pages); button disabled with spinner while rows stay visible; "Last updated HH:MM:SS"; "New"/"Updated" row badges replaced on each refresh, none on first load; filter kept; failure keeps previous rows and shows the banner. No timers.
    - Demo: click Refresh and see the timestamp update; changed rows are marked.
    - _Requirements: 10.1, 10.2, 10.3, 10.4, 10.5, 10.6, 10.7, 10.8_

- [x] 12. Detail popup
  - Implement `js/ui/modal.js` with a `<dialog>` and `showModal()`: title "{singular} {id}", spinner, `apiGet(pathFor(detailPath, {[idParam]: id}))`, `unwrapDetail`, label/value grid from `flattenForDisplay`, nested tables for object arrays, nested groups for objects, `<details>` Raw JSON in `<pre>`, error inside the modal, close on Escape, backdrop click, or Close, focus returned to the opening ID button.
  - Wire ID buttons in `table.js` to open the modal.
  - Demo: open details for an employee, a ticket (comments as nested table if present), and an email.
  - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6, 11.7, 11.8, 11.9, 11.10, 6.2_

- [x] 13. Time-off balance panel
  - Implement `js/ui/balance.js`: summary cards for scalar values, grouped cards for nested objects, its own error area.
  - In `main-view.js`, load `GET /time-off/balance` together with the Time off list on first load and on Refresh; a balance failure does not block the table.
  - Demo: Time off tab shows the balance above the table.
  - _Requirements: 10.2, 12.1, 12.2, 12.3_

- [x] 14. Final checkpoint: full manual verification
  - Run all tests. Then, against the real API in a fresh browser profile, check: first-run settings, sign in, every tab, filter, paging, Refresh marks, detail popup on every tab, balance panel, a wrong Base URL showing the network banner, sign out keeping settings, clear settings. Check keyboard-only use of tabs and the modal, and a 360 px wide viewport.
  - Search `index.html`, `css/`, `js/`, `tests/`, and `README.md` and confirm they contain no real Client ID, Client Secret, username, or password value.
  - _Requirements: all_

- [x] 15. README and Amplify deployment instructions
  - Write `README.md` at the repository root: what the app is; frontend-only scope; run locally (`npx serve .` or `python3 -m http.server`); run tests; deploy to Amplify Hosting (manual upload of `index.html`, `css/`, and `js/`, or Git-connected with artifacts `baseDirectory: /` and no build commands set in the Amplify console); first-run settings (which Settings field takes which value, without any real values); security notice; troubleshooting table (CORS failure, `USER_PASSWORD_AUTH` not enabled, secret hash mismatch, 401 on both token types, unsupported challenge).
  - Keep the repository root limited to `index.html`, `package.json`, `README.md`, `.gitignore`, `api-schema.json`, and the `css/`, `js/`, `tests/`, `.kiro/` directories.
  - _Requirements: 17.2, 17.3, 17.4, 17.5_

- [x] 16. Move the app from `web/` to the repository root
  - [x] 16.1 Move the app files to the repository root
    - Move `web/index.html`, `web/css/`, `web/js/` (including `js/ui/`), and `web/package.json` to the repository root with `git mv` if the directory is a git repository, otherwise `mv`. Then remove the empty `web/` directory.
    - Fix any relative paths and test imports. Tests that import or scan `web/js` must now use `js/`, including the scan in `tests/security.test.mjs` and the `../web/js/*.js` imports in the other test files.
    - _Requirements: 15.5, 17.1, 17.2, 17.3, 17.5_
  - [x] 16.2 Move `api-details.txt` out of the repository
    - Move `api-details.txt` to the parent directory of the repository (`/Users/viet/data/repo/quick/`) without printing its contents.
    - Keep the `.gitignore` entries `api-details.txt` and `node_modules/`.
    - _Requirements: 15.5, 17.1, 17.5_
  - [x] 16.3 Update `README.md` for the root layout
    - Cover run locally (`npx serve .` or `python3 -m http.server`), run tests, Amplify deployment from the root (Git-connected with `baseDirectory: /` and no build commands, or manual upload of `index.html`, `css/`, and `js/` only), and first-run settings without any reference to `api-details.txt`.
    - Document the accepted trade-off: when the root is published, `tests/`, `.kiro/`, `api-schema.json`, `README.md`, and `node_modules/` may be publicly reachable, but none contains a secret.
    - _Requirements: 15.5, 17.2, 17.3, 17.4, 17.5_
  - [x] 16.4 Verify the new layout
    - Run `node --test "tests/*.test.mjs"` from the repository root and confirm all tests pass.
    - Confirm `index.html`, `css/`, `js/`, `tests/`, and `README.md` contain no `web/` path references and no `api-details.txt` references other than the `.gitignore` entry.
    - Confirm the repository root contains only the allowed items: `index.html`, `package.json`, `README.md`, `.gitignore`, `api-schema.json`, `css/`, `js/`, `tests/`, and `.kiro/` (plus git-ignored `node_modules/` if present).
    - _Requirements: 15.5, 17.1, 17.2, 17.3, 17.5_

- [x] 17. Add `amplify.yml` for Amplify Hosting
  - Create `amplify.yml` at the repository root with `version: 1`, `frontend.phases.build.commands` containing only a single `echo` no-build placeholder (no `preBuild`, no `npm install`), and `frontend.artifacts` with `baseDirectory: /` and `files` listing `index.html`, `css/**/*`, and `js/**/*`, so that `tests/`, `.kiro/`, `api-schema.json`, `README.md`, and `package.json` are not published.
  - Reason: Amplify detected the root `package.json` and ran its default Node build, which failed with "Artifact directory doesn't exist: dist".
  - `.gitignore` is unchanged. Do not edit `README.md`, `requirements.md`, or `design.md`.
  - Unverified: the exact `files` list combined with `baseDirectory: /` has not been checked against AWS documentation. The first Amplify deploy is the test; if the artifact is wrong or empty, adjust the `files` patterns or `baseDirectory`.
  - _Requirements: 17.1, 17.2, 17.3_

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "3.1", "4.1"] },
    { "id": 3, "tasks": ["3.2", "4.2"] },
    { "id": 4, "tasks": ["5", "6.1"] },
    { "id": 5, "tasks": ["6.2", "6.3"] },
    { "id": 6, "tasks": ["7"] },
    { "id": 7, "tasks": ["8.1", "8.2", "8.3"] },
    { "id": 8, "tasks": ["8.4"] },
    { "id": 9, "tasks": ["9"] },
    { "id": 10, "tasks": ["10.1", "11.1", "12", "13"] },
    { "id": 11, "tasks": ["10.2", "10.3", "11.2"] },
    { "id": 12, "tasks": ["11.3"] },
    { "id": 13, "tasks": ["14"] },
    { "id": 14, "tasks": ["15"] },
    { "id": 15, "tasks": ["16.1", "16.2"] },
    { "id": 16, "tasks": ["16.3"] },
    { "id": 17, "tasks": ["16.4"] },
    { "id": 18, "tasks": ["17"] }
  ]
}
```
