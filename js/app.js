// Bootstrap and view router.
// Views: 'settings' (first-run or edit), 'signin', 'main'. Never log settings, tokens, or passwords.

import { el, clear } from './dom.js';
import { loadSettings, saveSettings, clearSettings, TOKEN_TYPE_KEY } from './settings.js';
import { loadSession, clearSession, saveSession, signIn, displayName, AuthError } from './auth.js';
import { renderSettingsView } from './ui/settings-view.js';
import { renderSignInView } from './ui/signin-view.js';
import { renderMainView } from './ui/main-view.js';
import { openDetail, closeDetail } from './ui/modal.js';
import { showMessage, dismiss } from './ui/banner.js';
import { apiGet, configureApi } from './api.js';

const SETTINGS_FIELDS = ['apiBaseUrl', 'region', 'clientId', 'clientSecret'];
const SESSION_EXPIRED_MESSAGE = 'Your session has expired. Sign in again.';

// ---------- in-memory tab cache (Requirement 5.5) ----------

/** Per-entity TabState, keyed by entity key. Later tasks (main view) read and write this. */
export const cache = { tabs: {} };

/** Drop all cached tab data. Called on settings change, clear settings, and sign out. */
export function resetCache() {
  cache.tabs = {};
}

// ---------- storage wrappers (never throw) ----------

function safe(fn, fallback = null) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export function getSettings() {
  return safe(() => loadSettings());
}

export function getSession() {
  return safe(() => loadSession());
}

function forgetTokenType() {
  safe(() => globalThis.localStorage.removeItem(TOKEN_TYPE_KEY));
}

/** Remove the Session, remembered token type, and cached tab data. Settings are kept. */
export function endSession() {
  safe(() => clearSession());
  forgetTokenType();
  resetCache();
}

function sameSettings(a, b) {
  if (!a || !b) return false;
  return SETTINGS_FIELDS.every((key) => (a[key] || '') === (b[key] || ''));
}

// ---------- DOM roots ----------

const viewRoot = () => document.getElementById('view');
const headerRoot = () => document.getElementById('header-actions');

/** Banner notice; empty text dismisses it. */
function showNotice(message) {
  if (message) showMessage(message);
  else dismiss();
}

// ---------- header ----------

/** Header actions: signed-in user and Sign out (when a session exists), and Settings. */
function renderHeader(current) {
  const root = headerRoot();
  if (!root) return;
  clear(root);
  if (!getSettings()) return; // first-run: no header actions

  const items = [];
  const session = getSession();
  if (session) {
    const name = session.displayName || safe(() => displayName(session), '') || '';
    if (name) items.push(el('span', { class: 'header-user', title: 'Signed in user' }, name));
  }
  items.push(
    el(
      'button',
      {
        type: 'button',
        class: 'btn btn-header',
        'aria-current': current === 'settings' ? 'page' : null,
        on: { click: () => { if (current !== 'settings') showSettings(); } },
      },
      'Settings',
    ),
  );
  if (session) {
    items.push(
      el('button', { type: 'button', class: 'btn btn-header', on: { click: handleSignOut } }, 'Sign out'),
    );
  }
  for (const item of items) root.appendChild(item);
}

/** Requirement 5.4: remove Session, token type, and cached data; keep Settings. */
function handleSignOut() {
  endSession();
  showSignIn();
}

// ---------- router ----------

let currentView = null;
let previousView = null;
/** Cleanup for the rendered view (for example the main view's hashchange listener). */
let teardownView = null;

/** View to return to from Settings (Cancel or unchanged Save). */
function returnView() {
  if (!getSettings()) return 'settings';
  if (previousView === 'signin') return 'signin';
  return getSession() ? 'main' : 'signin';
}

/** The view the app should show on load, from stored state. */
function initialView() {
  if (!getSettings()) return 'settings';
  return getSession() ? 'main' : 'signin';
}

const RENDERERS = {
  settings: renderSettings,
  signin: renderSignIn,
  main: renderMain,
};

/**
 * Show a view. Main falls back to Sign-in without a session; both fall back to Settings
 * without settings (Requirement 1.1).
 * @param {'settings'|'signin'|'main'} name
 * @param {object} [opts]  passed to the renderer (e.g. {message} for Sign-in)
 */
export function showView(name, opts = {}) {
  let target = RENDERERS[name] ? name : initialView();
  if (target !== 'settings' && !getSettings()) target = 'settings';
  if (target === 'main' && !getSession()) target = 'signin';

  if (target !== currentView) previousView = currentView;
  currentView = target;

  if (teardownView) {
    const fn = teardownView;
    teardownView = null;
    safe(fn);
  }

  const root = viewRoot();
  clear(root);
  showNotice(null);
  renderHeader(target);
  RENDERERS[target](root, opts);
  // Keep focus a view placed on its first field; otherwise move focus to the view root.
  if (!root.contains(document.activeElement)) root.focus();
}

export const showSettings = () => showView('settings');
export const showSignIn = (message) => showView('signin', { message });
export const showMain = () => showView('main');

// ---------- views ----------

function renderSettings(root) {
  const stored = getSettings();
  renderSettingsView(root, {
    settings: stored,
    hasSession: Boolean(getSession()),
    onSave: (value) => handleSave(stored, value),
    onCancel: () => showView(returnView()),
    onClear: handleClear,
    testConnection,
  });
}

// ---------- test connection (Requirement 3) ----------

/**
 * Calls GET /employees?limit=1 through the normal authorized path and resolves with
 * {ok, message} for settings-view. Never rejects.
 *
 * Final 401 behavior: the global onSessionExpired (Requirement 6.7) is replaced for this call only,
 * so the user stays on Settings and sees why the test failed. The Session is left in place; the next
 * normal request applies Requirement 6.7 if it is really unusable.
 */
async function testConnection() {
  try {
    await apiGet('employees', { limit: 1 }, { onSessionExpired: () => {} });
    const type = safe(() => globalThis.localStorage.getItem(TOKEN_TYPE_KEY));
    const label = type === 'access' ? 'access token' : 'ID token';
    return { ok: true, message: `Connection works. The API accepted the ${label}.` };
  } catch (err) {
    return { ok: false, message: testFailureMessage(err) };
  }
}

/** Requirement 3.4-3.6. Message text holds no tokens or settings values. */
function testFailureMessage(err) {
  switch (err && err.kind) {
    case 'unauthorized':
      return 'The API rejected both the ID token and the access token.';
    case 'forbidden':
      return 'The API returned 403: this user is not authorized for this resource.';
    case 'network':
      return (
        'The browser could not reach the API. The likely cause is missing CORS configuration ' +
        `on API Gateway for this app's origin: ${globalThis.location.origin}.`
      );
    default:
      if (err && err.kind) {
        const status = err.status ? ` (${err.status})` : '';
        const body = err.bodyMessage ? `: ${err.bodyMessage}` : '';
        return `GET /${err.path || 'employees'} failed${status}${body}`;
      }
      return 'Connection test failed: unexpected error.';
  }
}

/** Requirement 6.7: renewal or both token types failed on a normal request. Settings are kept. */
function handleSessionExpired() {
  endSession();
  showSignIn(SESSION_EXPIRED_MESSAGE);
}

function handleSave(stored, value) {
  if (stored && sameSettings(stored, value)) {
    showView(returnView());
    return;
  }
  // First-run save or changed values (Requirement 2.3).
  endSession();
  try {
    saveSettings(value);
  } catch {
    showNotice('Could not save settings in this browser. Check that site storage is allowed.');
    return;
  }
  showSignIn();
}

function handleClear() {
  // Requirement 2.4: settings, session, token type, cached data.
  safe(() => clearSettings());
  endSession();
  showSettings();
}

function renderSignIn(root, { message } = {}) {
  renderSignInView(root, { message, onSubmit: handleSignIn });
}

/**
 * Requirement 4.2-4.8: InitiateAuth USER_PASSWORD_AUTH. The password is passed straight to
 * signIn and is never stored or logged. Errors propagate to the view, which shows userMessage.
 */
async function handleSignIn(username, password) {
  const settings = getSettings();
  if (!settings) {
    showSettings();
    return;
  }
  const session = await signIn(settings, username, password);
  try {
    saveSession(session);
  } catch {
    throw new AuthError('StorageError', 'Could not save the sign-in in this browser. Check that site storage is allowed.');
  }
  // A new sign-in starts with no cached tab data (Requirement 5.5).
  resetCache();
  showMain();
}

/** Main screen (Requirements 7, 8, 11). */
function renderMain(root) {
  const get = (path, query) => apiGet(path, query);
  const view = renderMainView(root, {
    cache,
    apiGet: get,
    onOpenDetail: (entity, id, button) => openDetail({ entity, id, opener: button, apiGet: get }),
  });
  teardownView = () => {
    closeDetail();
    view.destroy();
  };
}

// ---------- bootstrap ----------

configureApi({ onSessionExpired: handleSessionExpired });
showView(initialView());
