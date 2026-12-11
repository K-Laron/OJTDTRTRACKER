import { gzip } from 'node:zlib';
import { promisify } from 'node:util';
import { isEtagFresh } from './resource-version.js';

const gzipAsync = promisify(gzip);

// Pre-serialized (and pre-gzipped) GET payloads, keyed by resource version.
// A version bump on mutation naturally orphans the stale entry, so repeat
// requests at the same version skip the database query, JSON.stringify,
// and gzip entirely. Keyed by (user, resource, query); bounded by simple
// oldest-first eviction. Like the version ETags, this assumes the single
// local server process and agrees with direct-DB edits only after restart.
const MAX_ENTRIES = 200;
const cache = new Map();

export function isLoopback(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function wantsGzip(req) {
  return !isLoopback(req.ip) && Boolean(req.acceptsEncodings?.('gzip'));
}

export async function sendCachedJson(req, res, { key, version, etag, compute }) {
  res.setHeader('ETag', etag);
  if (isEtagFresh(req, etag)) return res.status(304).end();

  let entry = cache.get(key);
  if (!entry || entry.version !== version) {
    const data = await compute();
    entry = { version, plain: JSON.stringify(data), gzipped: null };
    cache.set(key, entry);
    if (cache.size > MAX_ENTRIES) {
      cache.delete(cache.keys().next().value);
    }
  }

  res.type('application/json');
  if (wantsGzip(req)) {
    if (!entry.gzipped) entry.gzipped = await gzipAsync(entry.plain);
    res.setHeader('Content-Encoding', 'gzip');
    res.setHeader('Vary', 'Accept-Encoding');
    return res.send(entry.gzipped);
  }
  return res.send(entry.plain);
}
