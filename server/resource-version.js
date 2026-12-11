// Per-user resource versions for ETag-based conditional GETs.
//
// Every successful mutation goes through notifyClients(), which bumps the
// version for the affected resources. GET handlers can then answer
// If-None-Match with 304 before touching the database. Versions live in
// memory (single local server process); a restart resets them to 0, which
// only costs one full fetch because clients do not persist ETags.

const versions = new Map(); // `${userId}:${resource}` -> integer

function versionKey(userId, resource) {
  return `${userId}:${resource}`;
}

export function bumpResourceVersions(userId, resources) {
  if (!userId || !Array.isArray(resources)) return;
  for (const resource of resources) {
    const key = versionKey(userId, resource);
    versions.set(key, (versions.get(key) || 0) + 1);
  }
}

export function getResourceVersion(userId, resource) {
  return versions.get(versionKey(userId, resource)) || 0;
}

function djb2Hex(value) {
  let hash = 5381;
  const text = String(value || '');
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

// The query is part of the identity: /entries and /entries?page=2 have
// different bodies at the same resource version and must not share an ETag.
export function resourceEtag(userId, resource, query = '') {
  return `"${resource}-v${getResourceVersion(userId, resource)}-${djb2Hex(query)}"`;
}

export function isEtagFresh(req, etag) {
  const header = req.headers?.['if-none-match'];
  if (!header) return false;
  return header.split(',').map(part => part.trim()).includes(etag);
}
