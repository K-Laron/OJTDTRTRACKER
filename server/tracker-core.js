import {
  calculateOvertimeForDate,
  getScheduledWorkWindow,
  isScheduledWorkday,
} from '../shared/work-schedule.js';
import { buildCompletionForecast } from '../shared/forecast.js';
import {
  calculateEntryHours,
  calculateHours,
  calculateLate,
  calculateUndertime,
  parseTimeStrict,
  toLocalDateString as sharedToLocalDateString,
} from '../shared/time.js';
import { ValidationError } from './routes/errors.js';

export const DEFAULT_SETTINGS = {
  requiredHours: 486,
  breakDuration: 60,
  expectedTimeIn: '08:00',
  expectedTimeOut: '17:00',
  weeklyTarget: 40,
  autoBackup: 'off',
  lastBackupDate: null,
  notificationsEnabled: false,
  clockInReminder: '08:00',
  clockOutReminder: '17:00',
  timeFormat: '12h',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}$/;
const HOLIDAY_TYPES = new Set(['holiday', 'sick_leave', 'vacation_leave']);
const HOLIDAY_SOURCES = new Set(['manual', 'public_api']);
export const ENTRY_STATUSES = new Set(['present', 'leave', 'vacation', 'holiday', 'no_ojt', 'absent']);
const ENTRY_EDITABLE_FIELDS = ['date', 'status', 'amTimeIn', 'amTimeOut', 'pmTimeIn', 'pmTimeOut', 'remarks', 'activities'];

function toNumber(value, fallback) {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function toLocalDateString(date = new Date()) {
  return sharedToLocalDateString(date);
}

export function parseTime(value) {
  return parseTimeStrict(value);
}

export {
  calculateEntryHours,
  calculateHours,
  calculateLate,
  calculateUndertime,
};

function normalizeText(value, maxLength = null, label = 'Text') {
  const normalized = value == null ? '' : String(value).trim();
  if (maxLength != null && normalized.length > maxLength) {
    throw new ValidationError(`${label} must be ${maxLength} characters or fewer`);
  }
  return normalized;
}

function normalizeStatus(value, fallback = 'absent') {
  const normalized = normalizeText(value).toLowerCase();
  if (!normalized) return fallback;
  if (!ENTRY_STATUSES.has(normalized)) {
    throw new ValidationError('Entry status is invalid');
  }
  return normalized;
}

function isPresentStatus(status) {
  return status === 'present';
}

function isExcludedWorkdayStatus(status) {
  return status === 'holiday' || status === 'leave' || status === 'vacation' || status === 'no_ojt';
}

function normalizeTime(value, label) {
  const normalized = normalizeText(value);
  if (!normalized) return '';
  if (parseTime(normalized) == null) {
    throw new ValidationError(`${label} must be a valid HH:MM time`);
  }
  return normalized;
}

function assertDate(value, label = 'Date') {
  const normalized = normalizeText(value);
  if (!DATE_RE.test(normalized)) {
    throw new ValidationError(`${label} must be in YYYY-MM-DD format`);
  }
  const parsed = new Date(`${normalized}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError(`${label} is invalid`);
  }
  // JavaScript rolls overflow dates forward (2026-02-30 becomes Mar 2),
  // so confirm the components round-trip before accepting the date.
  const [year, month, day] = normalized.split('-').map(Number);
  if (parsed.getFullYear() !== year || parsed.getMonth() + 1 !== month || parsed.getDate() !== day) {
    throw new ValidationError(`${label} is invalid`);
  }
  return normalized;
}

export function normalizeSettings(settings = {}) {
  const expectedTimeIn = normalizeTime(settings.expectedTimeIn ?? DEFAULT_SETTINGS.expectedTimeIn, 'Expected Time In');
  const expectedTimeOut = normalizeTime(settings.expectedTimeOut ?? DEFAULT_SETTINGS.expectedTimeOut, 'Expected Time Out');
  const clockInReminder = normalizeTime(settings.clockInReminder ?? expectedTimeIn, 'Clock-In Reminder');
  const clockOutReminder = normalizeTime(settings.clockOutReminder ?? expectedTimeOut, 'Clock-Out Reminder');
  let lastBackupDate = null;
  if (settings.lastBackupDate) {
    const parsed = new Date(settings.lastBackupDate).getTime();
    if (Number.isNaN(parsed)) {
      throw new ValidationError('Last Backup Date is invalid');
    }
    lastBackupDate = new Date(parsed).toISOString();
  }

  return {
    requiredHours: Math.min(100000, Math.max(1, Math.round(toNumber(settings.requiredHours, DEFAULT_SETTINGS.requiredHours)))),
    breakDuration: Math.min(1440, Math.max(0, Math.round(toNumber(settings.breakDuration, DEFAULT_SETTINGS.breakDuration)))),
    expectedTimeIn,
    expectedTimeOut,
    weeklyTarget: Math.min(168, Math.max(1, Math.round(toNumber(settings.weeklyTarget, DEFAULT_SETTINGS.weeklyTarget)))),
    autoBackup: ['off', 'weekly', 'monthly'].includes(settings.autoBackup) ? settings.autoBackup : DEFAULT_SETTINGS.autoBackup,
    lastBackupDate,
    notificationsEnabled: Boolean(settings.notificationsEnabled),
    clockInReminder,
    clockOutReminder,
    timeFormat: settings.timeFormat === '24h' ? '24h' : '12h',
  };
}

export function normalizeProfile(profile = {}) {
  return {
    name: normalizeText(profile.name, 200, 'Name'),
    department: normalizeText(profile.department, 200, 'Department'),
    school: normalizeText(profile.school, 200, 'School'),
    supervisor: normalizeText(profile.supervisor, 200, 'Supervisor'),
    position: normalizeText(profile.position, 200, 'Position') || 'OJT Trainee',
    startDate: profile.startDate ? assertDate(profile.startDate, 'Start Date') : '',
  };
}

export function sanitizeHoliday(input = {}) {
  const date = assertDate(input.date, 'Holiday date');
  const name = normalizeText(input.name, 200, 'Holiday name');
  const type = normalizeText(input.type) || 'holiday';
  const source = normalizeText(input.source) || 'manual';

  if (!name) {
    throw new ValidationError('Holiday name is required');
  }
  if (!HOLIDAY_TYPES.has(type)) {
    throw new ValidationError('Holiday type is invalid');
  }
  if (!HOLIDAY_SOURCES.has(source)) {
    throw new ValidationError('Holiday source is invalid');
  }

  return { date, name, type, source };
}

function getComparableEntry(entry = {}) {
  return {
    date: entry.date || '',
    status: entry.status || '',
    amTimeIn: entry.amTimeIn || '',
    amTimeOut: entry.amTimeOut || '',
    pmTimeIn: entry.pmTimeIn || '',
    pmTimeOut: entry.pmTimeOut || '',
    remarks: entry.remarks || '',
    activities: entry.activities || '',
  };
}

function normalizeEntryFieldValue(field, value) {
  if (value == null) return '';
  if (field === 'date') return normalizeText(value);
  return normalizeText(value);
}

function getComparableHoliday(holiday = {}) {
  return {
    date: holiday.date || '',
    name: holiday.name || '',
    type: holiday.type || '',
    source: holiday.source || 'manual',
  };
}

function getComparableConfig(config = {}) {
  return {
    profile: normalizeProfile(config.profile || {}),
    settings: normalizeSettings(config.settings || {}),
    theme: config.theme === 'light' ? 'light' : 'dark',
  };
}

export function entriesConflict(currentEntry, previousState) {
  if (!previousState) return false;
  return JSON.stringify(getComparableEntry(currentEntry)) !== JSON.stringify(getComparableEntry(previousState));
}

export function resolveEntryUpdate(currentEntry, previousState, updates, settings = DEFAULT_SETTINGS) {
  if (!previousState || !entriesConflict(currentEntry, previousState)) {
    return {
      type: 'direct',
      entry: sanitizeEntry(updates, settings, { existingEntry: currentEntry, requireId: true }),
      conflictingFields: [],
      clientChangedFields: [],
      serverChangedFields: [],
    };
  }

  const currentComparable = getComparableEntry(currentEntry);
  const previousComparable = getComparableEntry(previousState);
  const clientChangedFields = ENTRY_EDITABLE_FIELDS.filter(field => (
    Object.prototype.hasOwnProperty.call(updates, field)
    && normalizeEntryFieldValue(field, updates[field]) !== previousComparable[field]
  ));
  const serverChangedFields = ENTRY_EDITABLE_FIELDS.filter(field => currentComparable[field] !== previousComparable[field]);
  const conflictingFields = clientChangedFields.filter(field => (
    serverChangedFields.includes(field)
    && normalizeEntryFieldValue(field, updates[field]) !== currentComparable[field]
  ));

  if (conflictingFields.length) {
    return {
      type: 'conflict',
      entry: null,
      conflictingFields,
      clientChangedFields,
      serverChangedFields,
    };
  }

  const mergedComparable = { ...currentComparable };
  for (const field of clientChangedFields) {
    mergedComparable[field] = normalizeEntryFieldValue(field, updates[field]);
  }

  return {
    type: 'merged',
    entry: sanitizeEntry(mergedComparable, settings, { existingEntry: currentEntry, requireId: true }),
    conflictingFields: [],
    clientChangedFields,
    serverChangedFields,
  };
}

export function sanitizeEntry(input = {}, settings = DEFAULT_SETTINGS, { existingEntry = null, requireId = true, now = null } = {}) {
  const effectiveSettings = normalizeSettings(settings);
  return sanitizeEntryWithEffectiveSettings(input, effectiveSettings, { existingEntry, requireId, now });
}

function sanitizeEntryWithEffectiveSettings(input = {}, effectiveSettings, { existingEntry = null, requireId = true, now = null } = {}) {
  const base = existingEntry ? {
    id: existingEntry.id,
    date: existingEntry.date,
    status: existingEntry.status,
    amTimeIn: existingEntry.amTimeIn,
    amTimeOut: existingEntry.amTimeOut,
    pmTimeIn: existingEntry.pmTimeIn,
    pmTimeOut: existingEntry.pmTimeOut,
    remarks: existingEntry.remarks,
    activities: existingEntry.activities,
    createdAt: existingEntry.createdAt,
  } : {};

  const merged = { ...base, ...input };
  const id = normalizeText(merged.id, 128, 'Entry id');
  if (requireId && !id) {
    throw new ValidationError('Entry id is required');
  }

  const date = assertDate(merged.date, 'Entry date');
  const rawAmTimeIn = normalizeTime(merged.amTimeIn, 'AM Time In');
  const rawAmTimeOut = normalizeTime(merged.amTimeOut, 'AM Time Out');
  const rawPmTimeIn = normalizeTime(merged.pmTimeIn, 'PM Time In');
  const rawPmTimeOut = normalizeTime(merged.pmTimeOut, 'PM Time Out');
  const hasAnyTime = Boolean(rawAmTimeIn || rawAmTimeOut || rawPmTimeIn || rawPmTimeOut);
  const status = normalizeStatus(merged.status, hasAnyTime ? 'present' : 'absent');
  const amTimeIn = isPresentStatus(status) ? rawAmTimeIn : '';
  const amTimeOut = isPresentStatus(status) ? rawAmTimeOut : '';
  const pmTimeIn = isPresentStatus(status) ? rawPmTimeIn : '';
  const pmTimeOut = isPresentStatus(status) ? rawPmTimeOut : '';

  if (isPresentStatus(status) && !amTimeIn && !pmTimeIn) {
    throw new ValidationError('At least one time in is required');
  }
  if (amTimeIn && amTimeOut && parseTime(amTimeIn) >= parseTime(amTimeOut)) {
    throw new ValidationError('AM Time Out must be after AM Time In');
  }
  if (pmTimeIn && pmTimeOut && parseTime(pmTimeIn) >= parseTime(pmTimeOut)) {
    throw new ValidationError('PM Time Out must be after PM Time In');
  }
  if (amTimeIn && pmTimeIn && parseTime(amTimeIn) >= parseTime(pmTimeIn)) {
    throw new ValidationError('PM Time In must be after AM Time In');
  }
  if (amTimeOut && pmTimeIn && parseTime(amTimeOut) > parseTime(pmTimeIn)) {
    throw new ValidationError('PM Time In cannot be before AM Time Out');
  }
  if (amTimeOut && pmTimeOut && parseTime(amTimeOut) >= parseTime(pmTimeOut)) {
    throw new ValidationError('PM Time Out must be after AM Time Out');
  }

  const entry = {
    id,
    date,
    status,
    amTimeIn,
    amTimeOut,
    pmTimeIn,
    pmTimeOut,
    remarks: normalizeText(merged.remarks, 500, 'Remarks'),
    activities: normalizeText(merged.activities, 10000, 'Activities'),
    // Only an existing entry keeps its stored timestamp. Client input
    // never sets createdAt, so forged backdated rows are impossible.
    createdAt: existingEntry?.createdAt || now || new Date().toISOString(),
  };

  const schedule = getScheduledWorkWindow(date, effectiveSettings || DEFAULT_SETTINGS);
  const hoursRendered = isPresentStatus(status) ? calculateEntryHours(entry) : 0;

  return {
    ...entry,
    hoursRendered,
    overtimeHours: isPresentStatus(status) ? calculateOvertimeForDate(date, hoursRendered) : 0,
    lateMinutes: isPresentStatus(status) && amTimeIn ? calculateLate(amTimeIn, schedule.expectedTimeIn) : 0,
    undertimeMinutes: isPresentStatus(status) && pmTimeOut ? calculateUndertime(pmTimeOut, schedule.expectedTimeOut) : 0,
  };
}

export function calculateCompletionForecast({ today, requiredHours, entries = [], holidays = [] } = {}) {
  return buildCompletionForecast({
    today: assertDate(today || toLocalDateString(new Date()), 'Forecast date'),
    requiredHours,
    entries,
    holidays,
    resolveStatus: entry => normalizeStatus(
      entry?.status,
      (entry?.amTimeIn || entry?.pmTimeIn || entry?.hoursRendered) ? 'present' : 'absent',
    ),
    isWorkday: isScheduledWorkday,
    isExcluded: status => isExcludedWorkdayStatus(status || ''),
  });
}

export function sanitizeImportPayload(payload = {}) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ValidationError('Import payload must be an object');
  }

  const settings = normalizeSettings(payload.settings || {});
  const profile = normalizeProfile(payload.profile || {});
  const theme = payload.theme === 'light' ? 'light' : 'dark';
  const entries = [];
  const holidays = [];
  const entryIds = new Set();
  const entryDates = new Set();
  const holidayDates = new Set();

  if (payload.entries != null && !Array.isArray(payload.entries)) {
    throw new ValidationError('Entries must be an array');
  }
  if (payload.holidays != null && !Array.isArray(payload.holidays)) {
    throw new ValidationError('Holidays must be an array');
  }
  if ((payload.entries || []).length > 10000) {
    throw new ValidationError('Import has too many entries');
  }
  if ((payload.holidays || []).length > 5000) {
    throw new ValidationError('Import has too many holidays');
  }

  for (const rawEntry of payload.entries || []) {
    const entry = sanitizeEntryWithEffectiveSettings(rawEntry, settings, { requireId: true });
    if (entryIds.has(entry.id)) {
      throw new ValidationError('Duplicate entry id in import');
    }
    if (entryDates.has(entry.date)) {
      throw new ValidationError(`Duplicate entry date: ${entry.date}`);
    }
    entryIds.add(entry.id);
    entryDates.add(entry.date);
    entries.push(entry);
  }

  for (const rawHoliday of payload.holidays || []) {
    const holiday = sanitizeHoliday(rawHoliday);
    if (holidayDates.has(holiday.date)) {
      throw new ValidationError(`Duplicate holiday date: ${holiday.date}`);
    }
    holidayDates.add(holiday.date);
    holidays.push(holiday);
  }

  return { entries, holidays, profile, settings, theme };
}

export function buildImportPreview(nextState, currentState = {}) {
  const currentEntries = Array.isArray(currentState.entries) ? currentState.entries : [];
  const currentHolidays = Array.isArray(currentState.holidays) ? currentState.holidays : [];
  const currentConfig = getComparableConfig({
    profile: currentState.profile || {},
    settings: currentState.settings || {},
    theme: currentState.theme || 'dark',
  });
  const nextConfig = getComparableConfig(nextState);

  const currentEntriesById = new Map(currentEntries.map(entry => [entry.id, getComparableEntry(entry)]));
  const nextEntriesById = new Map(nextState.entries.map(entry => [entry.id, getComparableEntry(entry)]));
  const currentHolidayByDate = new Map(currentHolidays.map(holiday => [holiday.date, getComparableHoliday(holiday)]));
  const nextHolidayByDate = new Map(nextState.holidays.map(holiday => [holiday.date, getComparableHoliday(holiday)]));

  let entriesAdded = 0;
  let entriesRemoved = 0;
  let entriesChanged = 0;
  let holidaysAdded = 0;
  let holidaysRemoved = 0;
  let holidaysChanged = 0;

  for (const [id, entry] of nextEntriesById) {
    if (!currentEntriesById.has(id)) entriesAdded++;
    else if (JSON.stringify(entry) !== JSON.stringify(currentEntriesById.get(id))) entriesChanged++;
  }
  for (const id of currentEntriesById.keys()) {
    if (!nextEntriesById.has(id)) entriesRemoved++;
  }

  for (const [date, holiday] of nextHolidayByDate) {
    if (!currentHolidayByDate.has(date)) holidaysAdded++;
    else if (JSON.stringify(holiday) !== JSON.stringify(currentHolidayByDate.get(date))) holidaysChanged++;
  }
  for (const date of currentHolidayByDate.keys()) {
    if (!nextHolidayByDate.has(date)) holidaysRemoved++;
  }

  const changedProfileFields = Object.keys(nextConfig.profile).filter(key => nextConfig.profile[key] !== currentConfig.profile[key]);
  const changedSettingFields = Object.keys(nextConfig.settings).filter(key => JSON.stringify(nextConfig.settings[key]) !== JSON.stringify(currentConfig.settings[key]));

  const nextEntryDates = nextState.entries.map(entry => entry.date).sort();

  return {
    current: {
      entries: currentEntries.length,
      holidays: currentHolidays.length,
      theme: currentConfig.theme,
      profileName: currentConfig.profile.name || '',
    },
    incoming: {
      entries: nextState.entries.length,
      holidays: nextState.holidays.length,
      theme: nextConfig.theme,
      profileName: nextConfig.profile.name || '',
      startDate: nextEntryDates[0] || null,
      endDate: nextEntryDates[nextEntryDates.length - 1] || null,
    },
    diff: {
      entriesAdded,
      entriesRemoved,
      entriesChanged,
      holidaysAdded,
      holidaysRemoved,
      holidaysChanged,
      themeChanged: currentConfig.theme !== nextConfig.theme,
      changedProfileFields,
      changedSettingFields,
    },
  };
}
