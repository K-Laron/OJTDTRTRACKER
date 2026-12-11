import { User } from '../models.js';
import { verifyAuthToken } from '../services/auth-token.js';
import { cacheAuth, getCachedAuth } from '../services/auth-cache.js';

export const AUTH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export function isAuthTokenExpired(createdAt, now = Date.now(), ttlMs = AUTH_TOKEN_TTL_MS) {
  // A token with no usable issue time cannot prove it is fresh. Expire it
  // so the user signs in again and receives a timestamped token.
  if (!createdAt) return true;
  const createdTime = new Date(createdAt).getTime();
  if (Number.isNaN(createdTime)) return true;
  return (now - createdTime) > ttlMs;
}

// A userId header alone identifies a user to anyone who knows or guesses the
// id. Require the session token issued at login as well.
export async function requireAuth(req, res, next) {
  const userId = req.headers['x-user-id'];
  const authToken = req.headers['x-auth-token'];
  if (!userId || !authToken) return res.status(401).json({ error: 'Unauthorized' });

  try {
    // Verified sessions are cached briefly so repeat calls skip the database.
    // getCachedAuth returns the token creation date, or null on a miss.
    const cached = getCachedAuth(userId, authToken);
    if (cached !== null) {
      if (isAuthTokenExpired(cached)) {
        return res.status(401).json({ error: 'Session expired' });
      }
      req.userId = userId;
      return next();
    }

    const user = await User.findById(userId).select('authTokenHash authTokenCreatedAt').lean();
    if (!user?.authTokenHash || !verifyAuthToken(user.authTokenHash, authToken)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (isAuthTokenExpired(user.authTokenCreatedAt)) {
      return res.status(401).json({ error: 'Session expired' });
    }
    cacheAuth(userId, authToken, user.authTokenCreatedAt);
    req.userId = userId;
    next();
  } catch (err) {
    next(err);
  }
}
