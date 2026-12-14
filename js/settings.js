// Settings storage and validation. Values are entered by the user at runtime and kept in localStorage,
// or fall back to the deploy-generated APP_CONFIG in ./config.js.
// Never log settings values (the client secret in particular).

import { APP_CONFIG } from './config.js';

export const SETTINGS_KEY = 'hrviewer.settings';
export const TOKEN_TYPE_KEY = 'hrviewer.tokenType';

const REGION_RE = /^[a-z]{2}(-gov)?-[a-z]+-\d$/;
const HOST_REGION_RE = /\.([a-z]{2}(?:-gov)?-[a-z]+-\d)\.amazonaws\.com$/;

// Resolved at call time so the module imports cleanly where localStorage does not exist (Node tests).
function defaultStorage() {
  return globalThis.localStorage;
}

function str(value) {
  return value === undefined || value === null ? '' : String(value).trim();
}

/**
 * Trim and make the URL end with exactly one '/'.
 * '.../prod', '.../prod/', '.../prod//' -> '.../prod/'
 */
export function normalizeBaseUrl(url) {
  return str(url).replace(/\/+$/, '') + '/';
}

/** 'https://x.execute-api.us-west-2.amazonaws.com/prod' -> 'us-west-2'; otherwise null. */
export function regionFromUrl(url) {
  let host;
  try {
    host = new URL(str(url)).hostname.toLowerCase();
  } catch {
    return null;
  }
  const match = HOST_REGION_RE.exec(host);
  return match ? match[1] : null;
}

/**
 * The client secret is optional: app clients created by the deploy script have no secret.
 * @param {Partial<Settings>} input
 * @returns {{valid:boolean, errors: Record<string,string>, value: Settings}}
 */
export function validateSettings(input = {}) {
  const src = input || {};
  const value = {
    apiBaseUrl: normalizeBaseUrl(src.apiBaseUrl),
    region: str(src.region),
    clientId: str(src.clientId),
    clientSecret: str(src.clientSecret),
  };
  const errors = {};

  if (!str(src.apiBaseUrl)) {
    errors.apiBaseUrl = 'API Base URL is required.';
  } else {
    let parsed = null;
    try {
      parsed = new URL(value.apiBaseUrl);
    } catch {
      parsed = null;
    }
    if (!parsed) errors.apiBaseUrl = 'Enter a valid URL.';
    else if (parsed.protocol !== 'https:') errors.apiBaseUrl = 'The URL must start with https://.';
  }

  if (!value.region) errors.region = 'Region is required.';
  else if (!REGION_RE.test(value.region)) errors.region = 'Enter an AWS region, for example us-west-2.';

  if (!value.clientId) errors.clientId = 'Client ID is required.';

  return { valid: Object.keys(errors).length === 0, errors, value };
}

/** @returns {Settings|null} null when nothing is stored or the stored value is unreadable. */
function readStored(storage) {
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(SETTINGS_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    return {
      apiBaseUrl: str(parsed.apiBaseUrl),
      region: str(parsed.region),
      clientId: str(parsed.clientId),
      clientSecret: str(parsed.clientSecret),
    };
  } catch {
    return null;
  }
}

/**
 * Stored settings win. Otherwise settings built from APP_CONFIG (no client secret) when its
 * apiBaseUrl and clientId are both non-empty. Otherwise null (first-run Settings screen).
 * @param {Storage} [storage]
 * @param {{apiBaseUrl:string, region:string, userPoolId:string, clientId:string}} [appConfig] injectable for tests
 * @returns {Settings|null}
 */
export function loadSettings(storage = defaultStorage(), appConfig = APP_CONFIG) {
  const stored = readStored(storage);
  if (stored) return stored;
  const cfg = appConfig || {};
  if (cfg.apiBaseUrl && cfg.clientId) {
    return { apiBaseUrl: cfg.apiBaseUrl, region: cfg.region, clientId: cfg.clientId, clientSecret: '' };
  }
  return null;
}

/** Validates, normalizes, and stores. Throws if invalid. Returns the stored value. */
export function saveSettings(settings, storage = defaultStorage()) {
  const { valid, errors, value } = validateSettings(settings);
  if (!valid) {
    // Field names only; never include values in the message.
    const err = new Error('Invalid settings: ' + Object.keys(errors).join(', '));
    err.errors = errors;
    throw err;
  }
  storage.setItem(SETTINGS_KEY, JSON.stringify(value));
  return value;
}

export function clearSettings(storage = defaultStorage()) {
  if (!storage) return;
  storage.removeItem(SETTINGS_KEY);
}
