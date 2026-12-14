// Dismissible error banner in #banner. One banner at a time; the newest replaces the older one.
// Text only (textContent via el()). Messages hold the request path, status, and the API body
// message, never tokens, headers, or settings values.

import { el, clear } from '../dom.js';

const ROOT_ID = 'banner';

function root() {
  return typeof document === 'undefined' ? null : document.getElementById(ROOT_ID);
}

function currentOrigin() {
  try {
    return globalThis.location.origin;
  } catch {
    return 'this origin';
  }
}

/**
 * Banner text for an ApiError (Requirement 14.1). Pure; exported for tests.
 * @param {{kind?: string, status?: number, path?: string, bodyMessage?: string}} err
 * @param {string} [origin]
 * @returns {string}
 */
export function errorText(err, origin = currentOrigin()) {
  if (err && err.kind === 'network') {
    return `Could not reach the API from ${origin}. API Gateway may not allow CORS for this origin.`;
  }
  if (err && err.kind) {
    const status = err.status ? ` (${err.status})` : '';
    const body = err.bodyMessage ? `: ${err.bodyMessage}` : '';
    return `GET /${err.path || ''} failed${status}${body}`;
  }
  return 'Something went wrong. Try again.';
}

/** Show a plain text message in the banner. Empty or missing text dismisses it. */
export function showMessage(text) {
  const node = root();
  if (!node) return;
  clear(node);
  if (!text) return;
  node.appendChild(
    el(
      'div',
      { class: 'banner banner-error' },
      el('span', { class: 'banner-text' }, text),
      el(
        'button',
        { type: 'button', class: 'banner-close', 'aria-label': 'Dismiss error', on: { click: dismiss } },
        'Close',
      ),
    ),
  );
}

/** Show the banner for an ApiError. */
export function showError(apiError) {
  showMessage(errorText(apiError));
}

/** Remove the banner. */
export function dismiss() {
  const node = root();
  if (node) clear(node);
}
