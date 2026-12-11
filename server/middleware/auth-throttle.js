const ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
const ATTEMPT_LIMIT = 8;
// Per-IP ceiling across all usernames. Without it, rotating the username
// on every attempt dodges the per-account limit entirely (password
// spraying), so login and register failures count against both keys.
const IP_ATTEMPT_LIMIT = 30;
const SWEEP_THRESHOLD = 500;

// ponytail: process-local counter. Move to a shared store if the app is ever
// served by more than one process, otherwise the limit is per-process.
const attempts = new Map();
const ipAttempts = new Map();

function clientIp(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function attemptKey(req, username) {
  return `${clientIp(req)}:${String(username || '').toLowerCase()}`;
}

function sweep(map, now) {
  if (map.size < SWEEP_THRESHOLD) return;
  for (const [key, record] of map) {
    if (record.expiresAt <= now) map.delete(key);
  }
}

function isLimited(map, key, limit) {
  const record = map.get(key);
  if (!record) return false;
  if (record.expiresAt <= Date.now()) {
    map.delete(key);
    return false;
  }
  return record.count >= limit;
}

function recordFailure(map, key) {
  const now = Date.now();
  sweep(map, now);
  const record = map.get(key);
  map.set(key, record && record.expiresAt > now
    ? { count: record.count + 1, expiresAt: record.expiresAt }
    : { count: 1, expiresAt: now + ATTEMPT_WINDOW_MS });
}

export function isAuthLimited(req, username) {
  return isLimited(attempts, attemptKey(req, username), ATTEMPT_LIMIT)
    || isLimited(ipAttempts, clientIp(req), IP_ATTEMPT_LIMIT);
}

export function recordAuthFailure(req, username) {
  recordFailure(attempts, attemptKey(req, username));
  recordFailure(ipAttempts, clientIp(req));
}

export function clearAuthFailures(req, username) {
  attempts.delete(attemptKey(req, username));
  // The per-IP counter intentionally survives a successful login. One
  // valid credential should not reset the budget for spraying others.
}
