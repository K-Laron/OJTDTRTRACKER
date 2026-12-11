// In-memory cache of verified (userId, token) sessions.
//
// requireAuth used to hit MongoDB on every API call just to read the stored
// token hash. A successful verification is cached for a short TTL keyed by
// userId + sha256(token), so repeat calls skip the database entirely.
// Login/register invalidate the user's entries (a re-login rotates the token
// in the DB, and the old token must stop working immediately, not at TTL).
import { hashAuthToken } from './auth-token.js';

const TTL_MS = 60_000;
const cache = new Map(); // `${userId}:${tokenHash}` -> { createdAt, cachedAt }

function keyFor(userId, token) {
  return `${userId}:${hashAuthToken(token)}`;
}

export function getCachedAuth(userId, token) {
  if (!userId || !token) return null;
  const key = keyFor(userId, token);
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() - entry.cachedAt > TTL_MS) {
    cache.delete(key);
    return null;
  }
  return entry.createdAt;
}

export function cacheAuth(userId, token, createdAt) {
  if (!userId || !token) return;
  cache.set(keyFor(userId, token), { createdAt, cachedAt: Date.now() });
}

export function invalidateUserAuth(userId) {
  if (!userId) return;
  const prefix = `${userId}:`;
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}
