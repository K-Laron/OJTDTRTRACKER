const API_BASE = '/api';

// GET responses are cached with their server ETag (a per-resource version,
// see server/resource-version.js). Repeat reads revalidate with
// If-None-Match and a 304 returns the cached body, so unchanged resources
// cost a headers-only round trip instead of a full payload transfer and
// parse. Entries are keyed by user id: resource versions are per user on
// the server, and a different account must never reuse another's cache.
const etagCache = new Map();

// Persist/restore just the ETag strings (not bodies) so a reload can
// revalidate to a 304 against the local state cache. A restored entry has
// no body; a 304 then falls through to one unconditional refetch.
export function exportEtagMap(userId = '') {
  const out = {};
  for (const [key, entry] of etagCache) {
    if (userId && !key.startsWith(`${userId}|`)) continue;
    if (entry?.etag) out[key] = entry.etag;
  }
  return out;
}

export function importEtagMap(map) {
  if (!map || typeof map !== 'object') return;
  for (const [key, etag] of Object.entries(map)) {
    if (typeof etag !== 'string' || !etag) continue;
    if (!etagCache.has(key)) etagCache.set(key, { etag, data: null });
  }
}

export async function request(path, options = {}, { on401 } = {}) {
  const method = String(options.method || 'GET').toUpperCase();
  const headers = { ...(options.headers || {}) };
  const userKey = headers['X-User-Id'] || headers['x-user-id'] || '';
  const cacheKey = `${userKey}|${path}`;
  let cached = null;

  if (method === 'GET') {
    cached = etagCache.get(cacheKey) || null;
    if (cached?.etag && !('If-None-Match' in headers) && !('if-none-match' in headers)) {
      headers['If-None-Match'] = cached.etag;
    }
  }

  const doFetch = (hdrs) => fetch(`${API_BASE}${path}`, { ...options, headers: hdrs });
  let res = await doFetch(headers);

  if (res.status === 304 && cached) {
    if (cached.data != null) {
      return structuredClone(cached.data);
    }
    const retryHeaders = { ...headers };
    delete retryHeaders['If-None-Match'];
    res = await doFetch(retryHeaders);
  }

  const contentType = res.headers.get('content-type') || '';
  const data = contentType.includes('application/json')
    ? await res.json().catch(() => null)
    : await res.text().catch(() => '');

  if (res.status === 401 && on401) {
    on401();
  }

  if (!res.ok) {
    const error = new Error(data?.error || (typeof data === 'string' && data) || `Request failed (${res.status})`);
    error.status = res.status;
    error.data = data;
    throw error;
  }

  if (method === 'GET' && res.ok && res.headers.get('etag')) {
    etagCache.set(cacheKey, { etag: res.headers.get('etag'), data: structuredClone(data) });
  }

  return data;
}

export function jsonBody(body, userId) {
  return {
    headers: { 'Content-Type': 'application/json', ...(userId ? { 'X-User-Id': userId } : {}) },
    body: JSON.stringify(body),
  };
}
