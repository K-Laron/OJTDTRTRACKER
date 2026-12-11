import { Config } from '../models.js';
import { DEFAULT_SETTINGS, normalizeSettings } from '../tracker-core.js';
import { notifyClients } from '../sync-hub.js';
import { writeAuditEvent } from './audit.service.js';
import { cleanConfigForAudit } from './snapshots.js';
import { getResourceVersion } from '../resource-version.js';

// A read must not write. A missing config document reads as empty defaults;
// the row is created on the first real update.
export async function getConfig(userId) {
  const config = await Config.findOne({ userId }).lean();
  if (config) return config;
  return { userId, key: 'main', profile: {}, settings: {}, theme: 'dark', signOffs: {} };
}

// Entry mutations need the user's settings on every write. Cache the
// normalized settings per user, keyed by the config resource version so
// any config mutation (including import) invalidates naturally.
const settingsCache = new Map();
const SETTINGS_CACHE_TTL_MS = 60_000;

export async function getUserSettings(userId) {
  const version = getResourceVersion(userId, 'config');
  const cached = settingsCache.get(userId);
  if (cached && cached.version === version && Date.now() - cached.at < SETTINGS_CACHE_TTL_MS) {
    return cached.settings;
  }
  const config = await Config.findOne({ userId }).select('settings').lean();
  const settings = normalizeSettings(config?.settings || DEFAULT_SETTINGS);
  settingsCache.set(userId, { settings, version, at: Date.now() });
  return settings;
}

export async function updateConfig(userId, body) {
  const { userId: _ignoredOwner, ...update } = body || {};
  const previousConfig = await Config.findOne({ userId }).lean();
  const config = await Config.findOneAndUpdate(
    { userId },
    update,
    { returnDocument: 'after', upsert: true }
  );
  const resultBody = config.toObject ? config.toObject() : config;
  // Best-effort audit: dispatched without awaiting so it adds no round
  // trip to the mutation response.
  writeAuditEvent({
    userId,
    entity: 'config',
    action: 'update',
    before: cleanConfigForAudit(previousConfig),
    after: cleanConfigForAudit(resultBody),
  }).catch(err => console.error('Audit write failed:', err));

  settingsCache.delete(userId);
  notifyClients(userId, ['config'], { config: resultBody });
  return { status: 200, body: resultBody };
}
