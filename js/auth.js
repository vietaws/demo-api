// Cognito sign-in, token renewal, and Session storage.
// Calls the Cognito user pool API directly (InitiateAuth). When a client secret is configured,
// SECRET_HASH is computed in the browser; app clients without a secret omit it.
// Never log or persist the password, tokens, or client secret here. signIn/renewSession return a
// Session; the caller decides when to save it.

export const SESSION_KEY = 'hrviewer.session';

const TARGET = 'AWSCognitoIdentityProviderService.InitiateAuth';
const CONTENT_TYPE = 'application/x-amz-json-1.1';
const SETTINGS_HINT = 'Check Client ID, Client Secret and region in Settings.';

// Resolved at call time so the module imports cleanly where sessionStorage does not exist (Node tests).
function defaultStorage() {
  return globalThis.sessionStorage;
}

export class AuthError extends Error {
  /**
   * @param {string} code  Cognito error name (prefix stripped), 'ChallengeNotSupported', 'NetworkError', etc.
   * @param {string} userMessage  Text safe to show on screen.
   */
  constructor(code, userMessage) {
    super(userMessage);
    this.name = 'AuthError';
    this.code = code;
    this.userMessage = userMessage;
  }
}

// ---------- encoding helpers ----------

function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function base64UrlToBytes(input) {
  let b64 = String(input).replace(/-/g, '+').replace(/_/g, '/');
  const pad = b64.length % 4;
  if (pad === 1) throw new Error('Invalid base64url');
  if (pad) b64 += '='.repeat(4 - pad);
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Base64(HMAC_SHA256(clientSecret, username + clientId)) using Web Crypto. */
export async function secretHash(clientSecret, username, clientId) {
  const enc = new TextEncoder();
  const subtle = globalThis.crypto && globalThis.crypto.subtle;
  if (!subtle) throw new AuthError('CryptoUnavailable', 'This browser does not support Web Crypto.');
  const key = await subtle.importKey(
    'raw',
    enc.encode(String(clientSecret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await subtle.sign('HMAC', key, enc.encode(String(username) + String(clientId)));
  return bytesToBase64(new Uint8Array(sig));
}

/** Decodes the JWT payload. No signature check: used for display and expiry only. Returns null if unreadable. */
export function decodeJwt(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length < 2 || !parts[1]) return null;
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(parts[1]));
    const payload = JSON.parse(json);
    return payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : null;
  } catch {
    return null;
  }
}

// ---------- Cognito call and error mapping ----------

function cognitoEndpoint(region) {
  return `https://cognito-idp.${region}.amazonaws.com/`;
}

/** 'com.amazonaws.cognito...#NotAuthorizedException' -> 'NotAuthorizedException' */
function errorName(raw) {
  if (!raw) return '';
  const s = String(raw);
  const afterHash = s.includes('#') ? s.slice(s.lastIndexOf('#') + 1) : s;
  return afterHash.split(':')[0].trim();
}

function withHint(msg) {
  const m = msg.trim();
  if (!m) return SETTINGS_HINT;
  return `${m}${/[.!?]$/.test(m) ? '' : '.'} ${SETTINGS_HINT}`;
}

/** Maps a Cognito error to an AuthError per design.md. Exported for tests. */
export function mapCognitoError(name, message) {
  const code = errorName(name) || 'UnknownError';
  const msg = message ? String(message) : '';
  const lower = msg.toLowerCase();

  if (code === 'NotAuthorizedException' && (lower.includes('user_password_auth') || lower.includes('flow not enabled'))) {
    return new AuthError(
      code,
      "The existing app client doesn't allow username/password sign-in. Ask the backend owner to enable ALLOW_USER_PASSWORD_AUTH.",
    );
  }
  if (lower.includes('secret hash')) {
    return new AuthError(code, "Client Secret doesn't match the Client ID. Check Settings.");
  }
  switch (code) {
    case 'NotAuthorizedException':
      return new AuthError(code, msg || 'Incorrect username or password.');
    case 'UserNotFoundException':
      return new AuthError(code, 'Incorrect username or password.');
    case 'PasswordResetRequiredException':
      return new AuthError(code, 'Password reset required; not supported in this app.');
    case 'InvalidParameterException':
    case 'ResourceNotFoundException':
      return new AuthError(code, withHint(msg));
    case 'TooManyRequestsException':
      return new AuthError(code, 'Too many attempts. Wait and try again.');
    default:
      return new AuthError(code, msg || 'Sign-in failed. Try again.');
  }
}

async function initiateAuth(settings, authFlow, authParameters, fetchFn) {
  const region = settings.region;
  let res;
  try {
    res = await fetchFn(cognitoEndpoint(region), {
      method: 'POST',
      headers: { 'Content-Type': CONTENT_TYPE, 'X-Amz-Target': TARGET },
      body: JSON.stringify({ AuthFlow: authFlow, ClientId: settings.clientId, AuthParameters: authParameters }),
    });
  } catch {
    throw new AuthError('NetworkError', `Could not reach Cognito in region ${region}. Check the region.`);
  }

  let body = null;
  try {
    const text = await res.text();
    body = text ? JSON.parse(text) : null;
  } catch {
    body = null;
  }

  if (!res.ok) {
    const headerType = res.headers && typeof res.headers.get === 'function' ? res.headers.get('x-amzn-errortype') : null;
    const name = (body && (body.__type || body.code)) || headerType || `HTTP ${res.status}`;
    const message = body && (body.message || body.Message);
    throw mapCognitoError(name, message);
  }
  if (!body || typeof body !== 'object') {
    throw new AuthError('InvalidResponse', 'Cognito returned an unexpected response.');
  }
  if (body.ChallengeName) {
    const challenge = String(body.ChallengeName);
    throw new AuthError('ChallengeNotSupported', `Sign-in needs ${challenge}, which this app doesn't support.`);
  }
  if (!body.AuthenticationResult) {
    throw new AuthError('InvalidResponse', 'Cognito returned no tokens.');
  }
  return body.AuthenticationResult;
}

// ---------- Session building ----------

function claimsOf(session) {
  return {
    id: decodeJwt(session && session.idToken) || {},
    access: decodeJwt(session && session.accessToken) || {},
  };
}

/** Cognito username for SECRET_HASH: access `username`, then ID `cognito:username`, then `sub`. */
function cognitoUsername(idClaims, accessClaims, fallback) {
  return accessClaims.username || idClaims['cognito:username'] || accessClaims.sub || idClaims.sub || fallback || '';
}

function expOf(claims, expiresIn, nowMs) {
  if (typeof claims.exp === 'number') return claims.exp;
  const secs = Number(expiresIn);
  return Math.floor(nowMs / 1000) + (Number.isFinite(secs) ? secs : 0);
}

function buildSession(result, previous, enteredUsername) {
  const nowMs = Date.now();
  const idToken = result.IdToken || (previous && previous.idToken) || '';
  const accessToken = result.AccessToken || (previous && previous.accessToken) || '';
  const refreshToken = result.RefreshToken || (previous && previous.refreshToken) || '';
  const id = decodeJwt(idToken) || {};
  const access = decodeJwt(accessToken) || {};
  const session = {
    idToken,
    accessToken,
    refreshToken,
    idExp: expOf(id, result.ExpiresIn, nowMs),
    accessExp: expOf(access, result.ExpiresIn, nowMs),
    username: cognitoUsername(id, access, (previous && previous.username) || enteredUsername),
    displayName: '',
  };
  session.displayName = displayName(session);
  return session;
}

/** True when settings carry a non-empty client secret (app clients without a secret omit SECRET_HASH). */
function hasClientSecret(settings) {
  return String((settings && settings.clientSecret) ?? '') !== '';
}

/** USER_PASSWORD_AUTH. Returns a Session; does not store it. Throws AuthError. */
export async function signIn(settings, username, password, fetchFn = globalThis.fetch) {
  const user = String(username ?? '').trim();
  const params = { USERNAME: user, PASSWORD: String(password ?? '') };
  if (hasClientSecret(settings)) {
    params.SECRET_HASH = await secretHash(settings.clientSecret, user, settings.clientId);
  }
  const result = await initiateAuth(settings, 'USER_PASSWORD_AUTH', params, fetchFn);
  return buildSession(result, null, user);
}

/** REFRESH_TOKEN_AUTH. Keeps the existing refresh token. Returns a new Session; does not store it. */
export async function renewSession(settings, session, fetchFn = globalThis.fetch) {
  if (!session || !session.refreshToken) throw new AuthError('NoRefreshToken', 'Your session has expired. Sign in again.');
  const { id, access } = claimsOf(session);
  const hashUser = cognitoUsername(id, access, session.username);
  const params = { REFRESH_TOKEN: session.refreshToken };
  if (hasClientSecret(settings)) {
    params.SECRET_HASH = await secretHash(settings.clientSecret, hashUser, settings.clientId);
  }
  const result = await initiateAuth(settings, 'REFRESH_TOKEN_AUTH', params, fetchFn);
  return buildSession(result, { ...session, username: hashUser }, hashUser);
}

// ---------- storage ----------

export function loadSession(storage = defaultStorage()) {
  if (!storage) return null;
  let raw;
  try {
    raw = storage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const s = JSON.parse(raw);
    if (!s || typeof s !== 'object' || !s.idToken || !s.accessToken || !s.refreshToken) return null;
    return s;
  } catch {
    return null;
  }
}

export function saveSession(session, storage = defaultStorage()) {
  storage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(storage = defaultStorage()) {
  if (!storage) return;
  storage.removeItem(SESSION_KEY);
}

/**
 * True when the token expires within skewSec seconds, or its expiry can't be read.
 * Accepts a JWT string or an exp value in epoch seconds.
 */
export function isExpiring(token, nowMs = Date.now(), skewSec = 60) {
  const exp = typeof token === 'number' ? token : (decodeJwt(token) || {}).exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return true;
  return exp * 1000 - nowMs <= skewSec * 1000;
}

/** ID token `email` claim, else `cognito:username`, else the stored username. */
export function displayName(session) {
  if (!session) return '';
  const { id, access } = claimsOf(session);
  return id.email || id['cognito:username'] || access.username || session.username || '';
}
