const SWEEP_THRESHOLD = 1000;

// Fixed-window limiter. Process-local like auth-throttle: this app runs
// as a single server process, so per-process counts are the real counts.
// Move to a shared store before running multiple processes.
export function createRateLimiter({ windowMs = 60_000, max = 600, keyFor = null } = {}) {
  const buckets = new Map();

  function sweep(now) {
    if (buckets.size < SWEEP_THRESHOLD) return;
    for (const [key, record] of buckets) {
      if (record.expiresAt <= now) buckets.delete(key);
    }
  }

  return function rateLimit(req, res, next) {
    const key = keyFor
      ? keyFor(req)
      : `${req.ip || req.socket?.remoteAddress || 'unknown'}:${req.userId || 'anon'}`;
    const now = Date.now();
    sweep(now);
    const record = buckets.get(key);

    if (!record || record.expiresAt <= now) {
      buckets.set(key, { count: 1, expiresAt: now + windowMs });
      return next();
    }
    if (record.count >= max) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((record.expiresAt - now) / 1000))));
      return res.status(429).json({ error: 'Too many requests. Try again later.' });
    }
    record.count += 1;
    return next();
  };
}

// Default key for authenticated routes: the verified user id when
// requireAuth has run, otherwise the client IP.
export function rateLimitKey(req) {
  return req.userId || req.ip || req.socket?.remoteAddress || 'unknown';
}
