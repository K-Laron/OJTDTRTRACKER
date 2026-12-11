import express from 'express';
import cors from 'cors';
import { gzip } from 'node:zlib';
import path from 'node:path';
import { isLoopback } from './payload-cache.js';

// Minimal gzip for JSON/text responses. The entries payload (free-text
// activities) compresses roughly 7x, which matters more than the CPU cost
// of gzip at this scale. Small bodies and already-encoded responses pass
// through untouched. Loopback requests skip it: on localhost the transfer
// is nearly free and gzip CPU costs more time than it saves (measured).
function gzipMiddleware(req, res, next) {
  if (req.method !== 'GET' || !req.acceptsEncodings('gzip') || isLoopback(req.ip)) return next();
  const originalEnd = res.end.bind(res);
  res.end = (chunk, encoding, callback) => {
    const cb = typeof callback === 'function' ? callback : undefined;
    if (!chunk || res.statusCode === 304 || res.getHeader('Content-Encoding')) {
      return originalEnd(chunk, encoding, callback);
    }
    const type = String(res.getHeader('Content-Type') || '');
    if (!type.includes('json') && !type.includes('text/')) {
      return originalEnd(chunk, encoding, callback);
    }
    const buffer = Buffer.isBuffer(chunk)
      ? chunk
      : Buffer.from(chunk, typeof encoding === 'string' ? encoding : undefined);
    if (buffer.length < 1024) {
      return originalEnd(chunk, encoding, callback);
    }
    gzip(buffer, (err, compressed) => {
      if (err) return originalEnd(chunk, encoding, cb);
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.removeHeader('Content-Length');
      return originalEnd(compressed, cb);
    });
    return res;
  };
  return next();
}
import entriesRoutes from './routes/entries.routes.js';
import auditRoutes from './routes/audit.routes.js';
import authRoutes from './routes/auth.routes.js';
import holidaysRoutes from './routes/holidays.routes.js';
import configRoutes from './routes/config.routes.js';
import importRoutes from './routes/import.routes.js';
import syncRoutes from './routes/sync.routes.js';
import bootstrapRoutes from './routes/bootstrap.routes.js';
import { createRateLimiter, rateLimitKey } from './middleware/rate-limit.js';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

export function createApp({ allowedOrigins = null, staticDir = null } = {}) {
  const app = express();
  const origins = allowedOrigins || new Set(
    String(process.env.CORS_ORIGINS || 'http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173,http://localhost:5000,http://127.0.0.1:5000')
      .split(',')
      .map(origin => origin.trim())
      .filter(Boolean),
  );

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    // HSTS is ignored over plain HTTP. It takes effect once a TLS proxy
    // fronts this process, which is the supported deployment shape.
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origins.has(origin)) return callback(null, true);
      return callback(new Error('CORS origin not allowed'));
    },
  }));
  app.use(express.json({ limit: '5mb' }));
  app.use(gzipMiddleware);
  // Generous ceiling for ordinary browsing. Import gets a much tighter
  // one in its own router because each call rewrites a whole account.
  app.use('/api', createRateLimiter({ windowMs: 60_000, max: 600, keyFor: rateLimitKey }));

  app.use('/api/bootstrap', bootstrapRoutes);
  app.use('/api/sync', syncRoutes);
  app.use('/api/entries', entriesRoutes);
  app.use('/api/audit', auditRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/holidays', holidaysRoutes);
  app.use('/api/config', configRoutes);
  app.use('/api/import', importRoutes);

  // Production single-process mode: this server also serves the built
  // frontend (dist/) so there is no extra preview process or proxy hop.
  // Hashed /assets files are fingerprinted by the build, so they get
  // immutable caching; everything else falls back to index.html (SPA).
  if (staticDir) {
    app.use(express.static(staticDir, {
      index: false,
      setHeaders(res, filePath) {
        if (filePath.split(path.sep).includes('assets')) {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.use((req, res, next) => {
      if ((req.method !== 'GET' && req.method !== 'HEAD') || req.path.startsWith('/api')) {
        return next();
      }
      return res.sendFile('index.html', { root: staticDir });
    });
  }

  app.use((req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const denied = err.message === 'CORS origin not allowed';
    return res.status(denied ? 403 : 500).json({ error: denied ? err.message : 'Internal server error' });
  });

  return app;
}
