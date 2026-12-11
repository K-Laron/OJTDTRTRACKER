import { Config } from '../models.js';
import { DEFAULT_SETTINGS, normalizeProfile, normalizeSettings } from '../tracker-core.js';
import { notifyClients } from '../sync-hub.js';
import { writeAuditEvent } from './audit.service.js';
import { cleanConfigForAudit } from './snapshots.js';
import { getResourceVersion } from '../resource-version.js';
import { ValidationError } from '../routes/errors.js';

function isPlainObject(value) {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function boundedText(value, maxLength, label) {
  const text = value == null ? '' : String(value).trim();
  if (text.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or fewer`);
  }
  return text;
}

const SIGNOFF_MONTH_RE = /^\d{4}-\d{2}$/;

// signOffs is a Mixed schema field, so nothing stops a client storing
// arbitrary shapes there. Rebuild it field by field: month keys only,
// and only supervisor/remarks/signedAt with sane lengths and a parseable
// timestamp. Anything else is dropped.
export function sanitizeSignOffs(value) {
  if (value == null) return {};
  if (!isPlainObject(value)) {
    throw new ValidationError('Sign-offs must be an object');
  }
  const entries = Object.entries(value);
  if (entries.length > 1000) {
    throw new ValidationError('Too many sign-offs');
  }
  const clean = {};
  for (const [monthKey, raw] of entries) {
    if (!SIGNOFF_MONTH_RE.test(monthKey) || !isPlainObject(raw)) continue;
    const signedAt = raw.signedAt ? new Date(raw.signedAt) : null;
    clean[monthKey] = {
      supervisor: boundedText(raw.supervisor, 200, 'Supervisor'),
      remarks: boundedText(raw.remarks, 500, 'Sign-off remarks'),
      signedAt: signedAt && !Number.isNaN(signedAt.getTime()) ? signedAt.toISOString() : new Date().toISOString(),
    };
  }
  return clean;
}

// Builds the only update document this route may apply. Keys are picked
// explicitly and values normalized, so operator keys ($set, dotted paths,
// userId, _id) in the request body have no effect.
export function buildConfigUpdate(body) {
  if (!isPlainObject(body)) {
    throw new ValidationError('Config update must be an object');
  }
  const update = {};
  if (Object.prototype.hasOwnProperty.call(body, 'profile')) {
    if (!isPlainObject(body.profile)) throw new ValidationError('Profile must be an object');
    update.profile = normalizeProfile(body.profile);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'settings')) {
    if (!isPlainObject(body.settings)) throw new ValidationError('Settings must be an object');
    update.settings = normalizeSettings(body.settings);
  }
  if (Object.prototype.hasOwnProperty.call(body, 'theme')) {
    update.theme = body.theme === 'light' ? 'light' : 'dark';
  }
  if (Object.prototype.hasOwnProperty.call(body, 'signOffs')) {
    update.signOffs = sanitizeSignOffs(body.signOffs);
  }
  return update;
}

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
  const update = buildConfigUpdate(body || {});
  const previousConfig = await Config.findOne({ userId }).lean();
  const config = await Config.findOneAndUpdate(
    { userId },
    { $set: update },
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
