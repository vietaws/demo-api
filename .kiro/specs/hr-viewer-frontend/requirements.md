# Requirements Document

## Introduction

The HR Viewer is a read-only, static web frontend for the existing **Workshop HR System API**. The API is an Amazon API Gateway REST API (`prod` stage, us-west-2) protected by an Amazon Cognito user pool. The API contract is defined in `api-schema.json`.

The frontend is built with vanilla HTML, CSS and JavaScript (ES modules), has no build step, and is deployed to AWS Amplify Hosting. Each main entity (employees, job listings, time-off requests, tickets, emails, calendar events) is shown as a tab containing a table. Clicking an object ID opens a popup with that object's details. Each tab has a manual Refresh button.

### Scope constraints

- **Frontend only.** This feature creates or changes no backend resources: no API Gateway changes, no Cognito user pool, app client, user, or callback URL changes, and no proxy or server-side code.
- **Existing connection details only.** The app connects with values the user types into the Settings and Sign-in screens by hand (API Base URL, Cognito region, Client ID, Client Secret, username, password). No connection file is part of the project. The region is us-west-2, taken from the Base URL.
- **No real credentials in the project.** Real credentials are never committed to the repository or placed in any deployed file.
- **Read-only.** Only `GET` operations are used. Create, update, and comment operations in the schema are out of scope.
- **No auto-refresh.** Refresh is manual only.

### Known external dependencies (not fixable from the frontend)

- The existing app client must allow the `USER_PASSWORD_AUTH` flow.
- API Gateway must return CORS headers that allow the app's origin and the `Authorization` header.

If either is missing, the app must report it clearly (see Requirement 3 and Requirement 14).

## Glossary

- **App**: The HR Viewer static web frontend.
- **Settings**: The connection configuration: API Base URL, Cognito region, Client ID, Client Secret.
- **Session**: The Cognito tokens (ID token, access token, refresh token) and their expiry for the signed-in user.
- **Entity**: One API resource collection shown as a tab (for example, Employees).
- **List endpoint**: The `GET` path that returns a collection for an Entity (for example, `GET /employees`).
- **Detail endpoint**: The `GET` path that returns one object by ID (for example, `GET /employees/{employee_id}`).
- **SECRET_HASH**: `Base64(HMAC_SHA256(clientSecret, username + clientId))`, required by Cognito for app clients that have a client secret.
- **Token type**: Which Cognito token the App sends as the Bearer token, `id` or `access`.

## Requirements

### Requirement 1: First-run configuration

**User Story:** As a user opening the App for the first time, I want to enter the connection settings once, so that the App can connect to the existing API without any values hard-coded in the code.

#### Acceptance Criteria

1. WHEN the App loads AND no Settings are stored in the browser THE SYSTEM SHALL show the Settings screen before any other screen.
2. THE SYSTEM SHALL ask for API Base URL, Cognito region, Client ID, and Client Secret on the Settings screen.
3. WHEN the user enters an API Base URL THE SYSTEM SHALL pre-fill the Cognito region from the URL if the URL contains an AWS region (for example, `us-west-2` from `*.execute-api.us-west-2.amazonaws.com`).
4. WHEN the user submits the Settings form THE SYSTEM SHALL validate that the API Base URL uses `https://`, that the region matches the AWS region format (for example, `us-west-2`), and that Client ID and Client Secret are not empty.
5. IF any Settings value is invalid THEN THE SYSTEM SHALL show a validation message next to the invalid field and SHALL NOT save the Settings.
6. WHEN valid Settings are submitted THE SYSTEM SHALL store them in `localStorage` and normalize the API Base URL to end with exactly one `/`.
7. THE SYSTEM SHALL mask the Client Secret input by default and provide a show/hide toggle.
8. THE SYSTEM SHALL NOT include any Settings values or test credentials in the source code or deployed files.

### Requirement 2: Edit and clear configuration

**User Story:** As a user, I want to change or remove the saved settings later, so that I can fix a wrong value or connect with different details.

#### Acceptance Criteria

1. THE SYSTEM SHALL show a Settings button in the header on every screen after first-run configuration.
2. WHEN the user opens Settings THE SYSTEM SHALL pre-fill the form with the stored values.
3. WHEN the user saves changed Settings THE SYSTEM SHALL clear the current Session, the remembered Token type, and all cached tab data, and then show the Sign-in screen.
4. WHEN the user chooses "Clear settings" AND confirms THE SYSTEM SHALL remove the stored Settings, Session, remembered Token type, and cached data, and then show the first-run Settings screen.
5. WHEN the page is reloaded or the user signs out THE SYSTEM SHALL keep the stored Settings.

### Requirement 3: Connection test

**User Story:** As a user, I want to test the connection, so that I can tell whether a failure comes from my settings, my credentials, or the backend configuration.

#### Acceptance Criteria

1. WHILE a Session exists THE SYSTEM SHALL offer a "Test connection" action on the Settings screen.
2. WHEN the user runs Test connection THE SYSTEM SHALL call `GET /employees?limit=1` using the normal authorized request path (Requirement 6).
3. WHEN the call succeeds THE SYSTEM SHALL show a success message including the Token type that worked.
4. IF the call fails with HTTP 401 after trying both Token types THEN THE SYSTEM SHALL report that the API rejected both the ID token and the access token.
5. IF the call fails with HTTP 403 THEN THE SYSTEM SHALL report that the user is not authorized for this resource.
6. IF the call fails without an HTTP response (network or CORS failure) THEN THE SYSTEM SHALL report that the browser could not reach the API and that the likely cause is missing CORS configuration on API Gateway for the App's origin, and SHALL show the App's origin.

### Requirement 4: Sign in

**User Story:** As a user, I want to sign in with my username and password inside the App, so that I can call the protected API.

#### Acceptance Criteria

1. WHEN Settings are stored AND no valid Session exists THE SYSTEM SHALL show the Sign-in screen with username and password fields.
2. WHEN the user submits the Sign-in form THE SYSTEM SHALL call the Cognito `InitiateAuth` operation at `https://cognito-idp.{region}.amazonaws.com/` with `AuthFlow` `USER_PASSWORD_AUTH`, the stored Client ID, and `AuthParameters` `USERNAME`, `PASSWORD`, and `SECRET_HASH`.
3. THE SYSTEM SHALL compute `SECRET_HASH` in the browser with the Web Crypto API as `Base64(HMAC_SHA256(clientSecret, username + clientId))`.
4. WHEN Cognito returns `AuthenticationResult` THE SYSTEM SHALL store the Session and show the main screen.
5. IF Cognito returns `NotAuthorizedException` THEN THE SYSTEM SHALL show the Cognito error message on the Sign-in screen.
6. IF Cognito returns an error stating that the `USER_PASSWORD_AUTH` flow is not enabled for the client THEN THE SYSTEM SHALL explain that the existing app client does not allow username/password sign-in and that this must be enabled by the backend owner.
7. IF Cognito returns `InvalidParameterException`, `ResourceNotFoundException`, or a secret hash error THEN THE SYSTEM SHALL show the Cognito message and suggest checking the Client ID, Client Secret, and region in Settings.
8. IF Cognito returns a `ChallengeName` (for example, `NEW_PASSWORD_REQUIRED` or an MFA challenge) THEN THE SYSTEM SHALL show that the challenge is not supported in this version and SHALL NOT store a Session.
9. THE SYSTEM SHALL NOT store the user's password anywhere.
10. WHILE a sign-in request is in progress THE SYSTEM SHALL disable the Sign-in button and show a loading indicator.

### Requirement 5: Session lifetime and sign out

**User Story:** As a signed-in user, I want my session to survive a page reload but end when I sign out or close the tab, so that I don't sign in on every reload and my tokens don't persist longer than needed.

#### Acceptance Criteria

1. THE SYSTEM SHALL store the Session in `sessionStorage`.
2. WHEN the page is reloaded AND a Session exists in `sessionStorage` THE SYSTEM SHALL show the main screen without asking the user to sign in.
3. THE SYSTEM SHALL show the signed-in user's email (from the ID token `email` claim, or the username if no email claim exists) in the header.
4. WHEN the user chooses Sign out THE SYSTEM SHALL remove the Session and all cached tab data, keep the Settings, and show the Sign-in screen.
5. THE SYSTEM SHALL keep cached tab data in memory only.

### Requirement 6: Authorized API requests

**User Story:** As a user, I want every API call to be authorized automatically, so that the App works whether the API expects the ID token or the access token, and keeps working after tokens expire.

#### Acceptance Criteria

1. THE SYSTEM SHALL send every API request to the stored API Base URL joined with the relative path, with header `Authorization: Bearer <token>`.
2. THE SYSTEM SHALL URL-encode every path parameter value with `encodeURIComponent`.
3. WHEN no Token type is remembered THE SYSTEM SHALL send the ID token first.
4. IF a request returns HTTP 401 AND the other Token type has not been tried for this request THEN THE SYSTEM SHALL retry the request once with the other Token type.
5. WHEN a request succeeds THE SYSTEM SHALL remember the Token type that worked in `localStorage` and use it first for later requests.
6. WHEN the token to be sent expires within 60 seconds THE SYSTEM SHALL first renew the Session with `InitiateAuth` `REFRESH_TOKEN_AUTH`, including `SECRET_HASH` computed with the user's Cognito username (the access token `username` claim, falling back to the ID token `cognito:username` claim, then `sub`).
7. IF the Session renewal fails THEN THE SYSTEM SHALL clear the Session and show the Sign-in screen with the message "Your session has expired. Sign in again."
8. THE SYSTEM SHALL use only HTTP `GET` for API calls.

### Requirement 7: Entity tabs

**User Story:** As a user, I want each main entity on its own tab, so that I can switch between HR data types quickly.

#### Acceptance Criteria

1. THE SYSTEM SHALL show these tabs, in this order: Employees (`/employees`), Job listings (`/job-listings`), Time off (`/time-off`), Tickets (`/tickets`), Emails (`/emails`), Calendar (`/calendar/events`).
2. WHEN the user opens a tab for the first time in a Session THE SYSTEM SHALL load that tab's List endpoint.
3. WHEN the user returns to a tab that has already loaded THE SYSTEM SHALL show the cached data without calling the API.
4. THE SYSTEM SHALL store the active tab in the URL hash (for example, `#tickets`) and open that tab after a reload.
5. IF the URL hash does not match a tab THEN THE SYSTEM SHALL open the Employees tab.
6. THE SYSTEM SHALL support switching tabs with the keyboard, following the WAI-ARIA tabs pattern (`role="tablist"`, `role="tab"`, `aria-selected`, arrow-key navigation).

### Requirement 8: Entity table

**User Story:** As a user, I want each tab to show its objects in a readable table, even though the API schema does not define most response shapes.

#### Acceptance Criteria

1. WHEN a List endpoint response is received THE SYSTEM SHALL find the list of items using this order: the Entity's known list key (for example, `employees`), then a top-level array response, then the first top-level property whose value is an array.
2. IF no array is found in the response THEN THE SYSTEM SHALL show an empty state and a "View raw response" option that displays the response JSON.
3. THE SYSTEM SHALL find each item's ID using this order: the Entity's ID parameter name (for example, `employee_id`), then `id`, then the first property whose name ends with `_id`.
4. THE SYSTEM SHALL build table columns with the ID column first, then the Entity's preferred columns that exist in the data, then other top-level properties found in the items, up to 7 columns in total.
5. THE SYSTEM SHALL render the ID cell as a link-style button that opens the Detail popup (Requirement 11).
6. IF an item has no detectable ID THEN THE SYSTEM SHALL show the row without a detail link.
7. THE SYSTEM SHALL show the number of items in the tab header. For Employees, IF the response contains `total_count` THEN THE SYSTEM SHALL show it as "loaded of total".
8. WHILE a tab's list is loading THE SYSTEM SHALL show a loading indicator in the table area.
9. WHEN the list is empty THE SYSTEM SHALL show "No items found".

### Requirement 9: Search and pagination

**User Story:** As a user, I want to filter and page through a tab's rows, so that I can find an object quickly.

#### Acceptance Criteria

1. THE SYSTEM SHALL show a text filter on each tab that matches, case-insensitively, any displayed cell value of a row.
2. THE SYSTEM SHALL paginate the filtered rows on the client side at 20 rows per page and show previous/next controls and the current page number.
3. WHEN the filter text changes THE SYSTEM SHALL return to page 1.
4. WHEN the Employees List response contains a `next_token` value THE SYSTEM SHALL show a "Load more" button that requests `GET /employees?next_token=<value>` and appends the returned items.
5. WHEN the Employees List response has no `next_token` value THE SYSTEM SHALL hide the "Load more" button.

### Requirement 10: Manual refresh with change highlighting

**User Story:** As a user, I want a Refresh button on each tab, so that I can check for new or updated objects in the current tab.

#### Acceptance Criteria

1. THE SYSTEM SHALL show a Refresh button and a "Last updated HH:MM:SS" label on each tab.
2. WHEN the user clicks Refresh THE SYSTEM SHALL reload only the active tab's List endpoint (and, for Time off, also the balance endpoint).
3. WHILE a refresh is in progress THE SYSTEM SHALL disable the Refresh button and show a loading indicator, and SHALL keep the current rows visible.
4. WHEN a refresh completes THE SYSTEM SHALL compare the new items with the previous items by ID, mark items with a new ID as "New", and mark items whose content changed as "Updated".
5. WHEN a later refresh completes THE SYSTEM SHALL replace the previous "New" and "Updated" marks with the marks from that refresh.
6. WHEN a refresh completes THE SYSTEM SHALL keep the current filter text.
7. IF a refresh fails THEN THE SYSTEM SHALL keep the previous rows and show the error (Requirement 14).
8. THE SYSTEM SHALL NOT refresh data automatically on a timer.

### Requirement 11: Detail popup

**User Story:** As a user, I want to click an object's ID and see its full details in a popup, so that I can inspect one record without leaving the tab.

#### Acceptance Criteria

1. WHEN the user activates an ID link THE SYSTEM SHALL open a modal dialog titled with the Entity name and the ID, and call the Entity's Detail endpoint with the URL-encoded ID.
2. WHILE the detail request is in progress THE SYSTEM SHALL show a loading indicator in the modal.
3. WHEN the detail response is received THE SYSTEM SHALL show the object's top-level fields as label/value pairs, with labels converted from `snake_case` to "Sentence case".
4. WHEN a field value is an array of objects THE SYSTEM SHALL show it as a nested table.
5. WHEN a field value is a nested object THE SYSTEM SHALL show it as nested label/value pairs.
6. THE SYSTEM SHALL provide a collapsible "Raw JSON" section showing the full formatted response.
7. IF the detail response wraps the object in a single top-level property (for example, `{ "employee": { ... } }`) THEN THE SYSTEM SHALL display the inner object.
8. IF the detail request fails THEN THE SYSTEM SHALL show the error inside the modal and keep the modal open.
9. WHEN the user presses Escape, clicks the backdrop, or clicks Close THE SYSTEM SHALL close the modal and return keyboard focus to the ID link that opened it.
10. WHILE the modal is open THE SYSTEM SHALL keep keyboard focus inside the modal.

### Requirement 12: Time-off balance

**User Story:** As a user on the Time off tab, I want to see my time-off balance, so that I see it next to my requests.

#### Acceptance Criteria

1. WHEN the Time off tab loads or refreshes THE SYSTEM SHALL also call `GET /time-off/balance`.
2. WHEN the balance response is received THE SYSTEM SHALL show its top-level numeric and text values as a summary panel above the Time off table, and show nested objects as grouped values.
3. IF the balance request fails THEN THE SYSTEM SHALL show the error inside the balance panel only and still show the Time off table.

### Requirement 13: Value formatting and status badges

**User Story:** As a user, I want values formatted consistently and statuses color-coded, so that the data is easy to scan.

#### Acceptance Criteria

1. WHEN a value is an ISO 8601 date-time string THE SYSTEM SHALL display it in the browser's locale with date and time.
2. WHEN a value is an ISO 8601 date-only string (`YYYY-MM-DD`) THE SYSTEM SHALL display it as a date without converting time zones.
3. WHEN a table cell value is an array of strings THE SYSTEM SHALL display the items joined with ", ".
4. WHEN a table cell value is an object or an array of objects THE SYSTEM SHALL display a short summary (for example, "3 items" or "{4 fields}").
5. WHEN a value is `null`, `undefined`, or an empty string THE SYSTEM SHALL display "-".
6. WHEN a field is named `status`, `priority`, or `type` THE SYSTEM SHALL display its value as a colored badge: green for approved, completed, closed, resolved, active, sent; orange for pending, open, in_progress, submitted, medium; red for rejected, cancelled, denied, high, urgent, critical; gray for any other value.

### Requirement 14: Error handling

**User Story:** As a user, I want clear error messages, so that I know what went wrong and what to do.

#### Acceptance Criteria

1. IF a list request fails with HTTP 403, HTTP 404, HTTP 5xx, or a network/CORS failure THEN THE SYSTEM SHALL show a dismissible error banner at the top of the main screen with the HTTP status (when available), the request path, and the message from the response body when it has one.
2. IF a request fails with HTTP 401 after both Token types and Session renewal fail THEN THE SYSTEM SHALL follow Requirement 6.7.
3. IF a response body is not valid JSON THEN THE SYSTEM SHALL treat it as an error and show the first 200 characters of the body.
4. THE SYSTEM SHALL NOT include tokens, the Client Secret, or the password in any error message or console log.

### Requirement 15: Security

**User Story:** As the owner of the App, I want reasonable browser-side protections, so that API data cannot inject scripts and secrets are not exposed more than necessary.

#### Acceptance Criteria

1. THE SYSTEM SHALL insert all API data into the page using `textContent` or DOM properties, and SHALL NOT use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write`, or `eval` with API data.
2. THE SYSTEM SHALL include a Content-Security-Policy `<meta>` tag in `index.html` that allows scripts, styles, images, and fonts from `'self'` only, allows network connections only to `'self'` and `https://*.amazonaws.com`, and sets `object-src 'none'` and `base-uri 'none'`. The CSP is delivered in the page so it does not depend on hosting-level custom headers.
3. THE SYSTEM SHALL load no third-party scripts, styles, or fonts.
4. THE SYSTEM SHALL show a notice on the Settings screen that the Client Secret and tokens are stored in this browser and are readable by anyone with access to it.
5. THE SYSTEM SHALL NOT contain any real credentials (Client Secret, Client ID, username, password, or tokens) in the repository or in any deployed file, and THE SYSTEM SHALL list `api-details.txt` and `node_modules/` in `.gitignore` as a safety net.

### Requirement 16: Visual style

**User Story:** As a user, I want a simple AWS-colored interface, so that the App looks clean and familiar without copying the AWS Console.

#### Acceptance Criteria

1. THE SYSTEM SHALL use a `#232F3E` header with white text, `#FF9900` for the active tab indicator and primary buttons, `#F2F3F3` page background, and white content panels.
2. THE SYSTEM SHALL use the system font stack and no web fonts.
3. THE SYSTEM SHALL keep the layout usable at a viewport width of 360 px and above, with tables scrolling horizontally when they do not fit.
4. THE SYSTEM SHALL provide a visible keyboard focus indicator on all interactive elements.
5. THE SYSTEM SHALL keep text contrast at WCAG 2.1 AA level (4.5:1 for normal text).

### Requirement 17: Static deployment on AWS Amplify Hosting

**User Story:** As the owner of the App, I want to deploy it to AWS Amplify Hosting without a build step, so that deployment is simple.

#### Acceptance Criteria

1. THE SYSTEM SHALL consist of static files (`index.html`, `css/`, and `js/`) at the repository root that run directly in current versions of Chrome, Edge, Firefox, and Safari without bundling or transpiling, and THE SYSTEM SHALL NOT use a `web/` directory.
2. THE SYSTEM SHALL be deployable to Amplify Hosting either by manual upload of `index.html`, `css/`, and `js/` only, or by a Git-connected app whose build settings publish the repository root as the artifact directory with no build commands.
3. THE SYSTEM SHALL work when served from any origin, including `http://localhost` and `https://<branch>.<app-id>.amplifyapp.com`.
4. THE SYSTEM SHALL document local run, test, deployment, first-run settings, the security notice, the public-reachability trade-off in criterion 6, and troubleshooting steps in `README.md` at the repository root.
5. THE SYSTEM SHALL keep the repository root limited to the files `index.html`, `package.json`, `README.md`, `.gitignore`, and `api-schema.json`, and the directories `css/`, `js/`, `tests/`, and `.kiro/`, with `node_modules/` listed in `.gitignore`.
6. WHERE the Git-connected Amplify deployment publishes the repository root, THE SYSTEM SHALL accept that `tests/`, `.kiro/`, `api-schema.json`, `README.md`, and `node_modules/` may be publicly reachable, provided none of them contains a secret.
