import { Config, Holiday } from '../models.js';
import { sanitizeHoliday } from '../tracker-core.js';
import { syncPhilippinePublicHolidays } from '../holiday-sync.js';
import { notifyClients } from '../sync-hub.js';
import { writeAuditEvent } from './audit.service.js';
import { cleanHolidayForAudit } from './snapshots.js';

// Single-document writes do not need a transaction; audit inserts are
// dispatched without awaiting so they add no round trip to the response
// (see entry.service.js).
function auditQuietly(event) {
  writeAuditEvent(event).catch(err => {
    console.error('Audit write failed:', err);
  });
}

const userSyncTimes = new Map();
const SYNC_CACHE_TTL_MS = 15 * 60 * 1000;

function clearUserSyncTime(userId) {
  for (const key of userSyncTimes.keys()) {
    if (key.startsWith(`${userId}:`)) userSyncTimes.delete(key);
  }
}

// One sync may touch at most this many upstream years. Without a cap a
// single request could fan out to ~200 fetches against date.nager.at.
const MAX_SYNC_YEARS = 5;

function getHolidaySyncYears(config) {
  const currentYear = new Date().getFullYear();
  const startYear = Number.parseInt(config?.profile?.startDate?.slice(0, 4), 10);
  // Clamp the look-back so an old or crafted startDate cannot turn every
  // read into a decades-long sync.
  const earliestYear = Number.isInteger(startYear)
    ? Math.max(Math.min(startYear, currentYear), currentYear - (MAX_SYNC_YEARS - 2))
    : currentYear;
  const years = [];

  for (let year = earliestYear; year <= currentYear + 1; year += 1) {
    years.push(year);
  }

  return years;
}

function getRequestedHolidaySyncYears(query = {}, config) {
  const currentYear = new Date().getFullYear();
  const requestedYears = [
    query.year,
    ...(Array.isArray(query.years)
      ? query.years
      : typeof query.years === 'string'
        ? query.years.split(',')
        : []),
  ]
    .flatMap(value => (Array.isArray(value) ? value : [value]))
    .map(value => Number.parseInt(String(value).trim(), 10))
    .filter(year => Number.isInteger(year) && year >= currentYear - 50 && year <= currentYear + 1);

  // Requested years win. When more than the cap arrive, keep the ones
  // nearest the current year, which are the ones the UI can show.
  const nearestFirst = years => [...new Set(years)]
    .sort((a, b) => Math.abs(a - currentYear) - Math.abs(b - currentYear) || a - b);
  const picked = nearestFirst(requestedYears).slice(0, MAX_SYNC_YEARS);
  if (picked.length < MAX_SYNC_YEARS) {
    for (const year of nearestFirst(getHolidaySyncYears(config))) {
      if (picked.length >= MAX_SYNC_YEARS) break;
      if (!picked.includes(year)) picked.push(year);
    }
  }
  return picked.sort((a, b) => a - b);
}

export async function listHolidays(userId, query = {}) {
  const [config, existingHolidays] = await Promise.all([
    Config.findOne({ userId }).select('profile.startDate').lean(),
    Holiday.find({ userId }).sort({ date: 1 }).lean(),
  ]);

  const syncYears = getRequestedHolidaySyncYears(query, config);
  const syncKey = `${userId}:${syncYears.join(',')}`;
  const lastSync = userSyncTimes.get(syncKey) || 0;
  const isForced = query.force === true || query.force === 'true';
  const shouldSync = isForced || (Date.now() - lastSync) > SYNC_CACHE_TTL_MS;

  let holidays = existingHolidays;
  if (shouldSync) {
    // Stamp the attempt up front so concurrent reads do not each queue a sync.
    userSyncTimes.set(syncKey, Date.now());
    const syncPromise = syncPhilippinePublicHolidays({
      userId,
      years: syncYears,
      HolidayModel: Holiday,
      existingHolidays,
    })
      .then(async (syncResult) => {
        if (syncResult.changed) {
          notifyClients(userId, ['holidays']);
          return Holiday.find({ userId }).sort({ date: 1 }).lean();
        }
        return null;
      })
      .catch((syncErr) => {
        console.error('Philippine holiday sync error:', syncErr);
        return null;
      });

    if (isForced) {
      // An explicit force is a user action: wait for fresh data.
      holidays = (await syncPromise) || holidays;
    }
    // Otherwise return what is stored now; the sync finishes in the
    // background and notifyClients pushes the update to open tabs.
  }

  return holidays;
}

export async function createHoliday(userId, body = {}) {
  const sanitizedHoliday = sanitizeHoliday(body);
  const existingHoliday = await Holiday.findOne({ userId, date: sanitizedHoliday.date });
  if (existingHoliday) {
    return { status: 400, body: { error: 'A holiday or leave already exists for this date' } };
  }

  const [holiday] = await Holiday.create([{ ...sanitizedHoliday, userId }]);
  auditQuietly({
    userId,
    entity: 'holiday',
    action: 'create',
    after: cleanHolidayForAudit(holiday.toObject()),
  });

  clearUserSyncTime(userId);
  notifyClients(userId, ['holidays'], { holidays: [holiday.toObject()] });
  return { status: 200, body: holiday.toObject() };
}

export async function updateHoliday(userId, date, body = {}) {
  const sanitizedHoliday = sanitizeHoliday({ ...body, date });
  const existingHoliday = await Holiday.findOne({ userId, date });
  const holiday = await Holiday.findOneAndUpdate(
    { userId, date },
    { ...sanitizedHoliday, userId },
    { returnDocument: 'after', upsert: true }
  );
  auditQuietly({
    userId,
    entity: 'holiday',
    action: existingHoliday ? 'update' : 'create',
    before: cleanHolidayForAudit(existingHoliday?.toObject()),
    after: cleanHolidayForAudit(holiday.toObject()),
  });

  notifyClients(userId, ['holidays'], { holidays: [holiday.toObject()] });
  return { status: 200, body: holiday.toObject() };
}

export async function deleteHoliday(userId, date) {
  const holiday = await Holiday.findOneAndDelete({ date, userId });
  if (!holiday) return { status: 404, body: { error: 'Holiday not found' } };

  try {
    await writeAuditEvent({
      userId,
      entity: 'holiday',
      action: 'delete',
      before: cleanHolidayForAudit(holiday.toObject()),
    });
  } catch (err) {
    console.error('Audit write failed:', err);
  }
  notifyClients(userId, ['holidays'], { deletedHolidays: [date] });
  return { status: 200, body: { success: true } };
}
