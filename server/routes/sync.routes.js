import { Router } from 'express';
import { User } from '../models.js';
import { verifyAuthToken } from '../services/auth-token.js';
import { cacheAuth, getCachedAuth } from '../services/auth-cache.js';
import { isAuthTokenExpired } from '../middleware/require-auth.js';
import { addSyncClient } from '../sync-hub.js';

const router = Router();

// The client reads this stream with fetch, so the session token travels
// in a header (X-User-Id / X-Auth-Token, same as every other route)
// instead of the URL, where it would land in logs and browser history.
// Expiry is enforced on both the cached and database paths.
router.get('/', async (req, res, next) => {
  const userId = req.headers['x-user-id'];
  const authToken = req.headers['x-auth-token'];
  try {
    const attach = () => {
      const cleanup = addSyncClient(userId, res);
      if (!cleanup) {
        return res.status(429).json({ error: 'Too many sync connections' });
      }
      req.on('close', cleanup);
      return undefined;
    };

    if (userId && authToken) {
      const cachedCreatedAt = getCachedAuth(userId, authToken);
      if (cachedCreatedAt !== null) {
        if (isAuthTokenExpired(cachedCreatedAt)) {
          return res.status(401).json({ error: 'Session expired' });
        }
        return attach();
      }
    }

    const user = userId && authToken
      ? await User.findById(userId).select('authTokenHash authTokenCreatedAt').lean()
      : null;
    if (!user?.authTokenHash || !verifyAuthToken(user.authTokenHash, authToken)) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    if (isAuthTokenExpired(user.authTokenCreatedAt)) {
      return res.status(401).json({ error: 'Session expired' });
    }
    cacheAuth(userId, authToken, user.authTokenCreatedAt);
    return attach();
  } catch (err) {
    return next(err);
  }
});

export default router;
