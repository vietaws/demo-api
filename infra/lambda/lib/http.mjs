// Response and request helpers shared by every Entity_Function.
// Plain ES module with no AWS SDK imports, so it loads under `node --test`.

// CORS headers added to every response (Requirement 8.1).
export const CORS = Object.freeze({
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Authorization,Content-Type',
  'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
});

// Error carrying an HTTP status code. The CRUD core throws it for 400/404/405;
// any other error is mapped to a generic 500 by the top-level wrapper.
export class HttpError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'HttpError';
    this.statusCode = statusCode;
  }
}

// API Gateway proxy response with Content-Type application/json and CORS.
// A 204 status always gets an empty body.
export function json(statusCode, bodyObj) {
  return {
    statusCode,
    headers: { 'Content-Type': 'application/json', ...CORS },
    body: statusCode === 204 ? '' : JSON.stringify(bodyObj === undefined ? null : bodyObj),
  };
}

// Error_Body response: { message } (Requirement 15.1).
export function error(statusCode, message) {
  return json(statusCode, { message: String(message) });
}

// 204 with an empty body and the CORS headers.
export function noContent() {
  return { statusCode: 204, headers: { ...CORS }, body: '' };
}

// Parse the proxy request body and require a plain JSON object (Requirement 10.7).
// Throws HttpError(400) when the body is missing, not valid JSON, or not an object.
export function parseJsonObject(event) {
  let raw = event && event.body;
  if (raw === undefined || raw === null || raw === '') {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  if (event.isBase64Encoded) {
    raw = Buffer.from(String(raw), 'base64').toString('utf8');
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(400, 'Request body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'Request body must be a JSON object');
  }
  return parsed;
}

// Caller email from the Cognito authorizer claims, or 'unknown' (Requirements 14.2, 14.3).
export function callerEmail(event) {
  const email = event?.requestContext?.authorizer?.claims?.email;
  return typeof email === 'string' && email !== '' ? email : 'unknown';
}

// Log err.message only. Never the event, headers, tokens, or err.stack (Requirement 15.4).
export function logError(err) {
  const message = err && typeof err.message === 'string' ? err.message : String(err);
  console.error(`Error: ${message}`);
}
