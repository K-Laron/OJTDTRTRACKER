import { signOffMonth, retractMonthSignOff, getMonthSignOff } from './lib/store-signoff.js';
import { getScheduledNonWorkingStatus, isScheduledWorkday } from '../shared/work-schedule.js';
import { toLocalDateString } from '../shared/time.js';
import { request as apiRequest } from './api/client.js';
import {
  NON_WORKING_STATUSES,
  collapseEntriesByDate,
  formatStatusLabel,
  normalizeEntryStatus,
  upsertEntryForDate,
} from './lib/entries.js';
import {
  getActivityTemplates,
  saveActivityTemplate,
  deleteActivityTemplate,
} from './lib/activity-templates.js';
import {
  computeAttendanceSummary,
  computeCurrentWeekHours,
  computeDataQualityAlerts,
  computeStatusSummary,
  computeSummaryPack,
  computeSummaryStats,
  computeCompletionEstimate,
  computeCompletionForecast,
  computeTrendData,
  resolveEntryOrStatusByDate,
} from './lib/store-analytics.js';
import {
  applyTemplateToDates,
  batchUpdateStatuses,
  findPreviousWorkingEntry,
  reusePreviousWorkingDay,
} from './lib/store-batch.js';
import {
  clearAllData,
  exportData,
  importData,
  previewImport,
  restoreConfig,
  restoreEntry,
  restoreHoliday,
  restoreStateSnapshot,
} from './lib/store-data-transfer.js';
import { refreshResources as fetchResources } from './lib/store-sync.js';
import {
  VersionedMemo,
  buildEntryIndex,
  buildHolidayIndex,
  normalizeHolidayYears,
  yearsInHolidays,
} from './lib/store-derived.js';
import { runOptimistic, entryConflictError } from './lib/store-mutations.js';
import {
  applyThemeClass,
  loadLocalCache,
  schedulePersist,
  persistLocalCache,
  login as sessionLogin,
  register as sessionRegister,
  changePassword as sessionChangePassword,
  logout as sessionLogout,
} from './lib/store-session.js';
import {
  startPolling as startSyncStream,
  stopPolling as stopSyncStream,
  handleSyncMessage,
  scheduleServerRefresh,
} from './lib/store-realtime.js';

// The store is a facade over cohesive helpers: session and local-cache
// persistence (store-session), the sync stream (store-realtime), derived
// reads (store-derived), and optimistic writes (store-mutations). Pages
// and the store-* lib modules only ever touch this public surface.

const DEFAULT_STATE = {
  profile: {
    name: '', department: '', school: '', supervisor: '',
    position: 'OJT Trainee', startDate: '',
  },
  settings: {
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
  },
  entries: [],
  holidays: [],
  theme: 'dark',
  signOffs: {},
};

const DEFAULT_RESOURCES = ['entries', 'holidays', 'config'];

function getYearMonthKey(year, month) {
  return `${year}-${String(month + 1).padStart(2, '0')}`;
}

function getWeekStartKey(dateString) {
  const date = new Date(`${dateString}T00:00:00`);
  const weekStart = new Date(date);
  weekStart.setDate(date.getDate() - date.getDay());
  return toLocalDateString(weekStart);
}

// Entry and holiday documents are flat JSON scalars from the server, so a
// shallow field comparison is enough to tell a real change from an echo
// of data already in state.
function shallowEqualDocuments(a, b) {
  if (a === b) return true;
  const aKeys = Object.keys(a || {});
  const bKeys = Object.keys(b || {});
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

class Store {
  constructor() {
    this.state = structuredClone(DEFAULT_STATE);
    this.listeners = [];
    this.undoStack = [];
    this.isHydrating = false;
    this.dataVersion = 0;
    this.resourceVersions = {
      entries: 0,
      holidays: 0,
      config: 0,
      auth: 0,
    };
    this._memo = new VersionedMemo(resource => this.getResourceVersion(resource));
    this.initSequence = 0;
    this.pendingLocalSyncSkips = 0;
    this._persistTimer = null;
    this._persistIdle = false;
    this._loadedFromCache = false;
    this.syncInFlight = null;
    this.syncQueued = new Set();
    this._syncAbort = null;
    this._pendingDelta = null;
    this._deltaTimer = null;
    this.syncedHolidayYears = new Set();
    this.holidaySyncStartDate = null;
    this.userId = localStorage.getItem('dtr_user_id') || null;
    this.username = localStorage.getItem('dtr_username') || null;
    this.authToken = localStorage.getItem('dtr_auth_token') || null;
    if (this.userId && this.authToken) {
      this._loadedFromCache = loadLocalCache(this, DEFAULT_STATE);
      this.init();
      this.startPolling();
    } else if (this.userId) {
      // The server now requires a session token, so a stored userId alone is
      // no longer a usable session. Drop it instead of retrying into a 401.
      this.logout();
    }
  }

  getAuthHeaders(extra = {}) {
    return {
      ...extra,
      'X-User-Id': this.userId,
      'X-Auth-Token': this.authToken,
    };
  }

  _schedulePersist() {
    schedulePersist(this);
  }

  _persistLocalCache() {
    persistLocalCache(this);
  }

  async init() {
    if (!this.userId || !this.authToken) return;
    const sequence = ++this.initSequence;
    const dataVersionAtStart = this.dataVersion;
    let applied = false;
    // With a local cache the app paints immediately from disk; bootstrap
    // only revalidates in the background. Without one, show loading.
    this.isHydrating = !this._loadedFromCache;
    if (!this._loadedFromCache) {
      this._notify({ resources: ['hydration'], forceRender: true });
    }
    try {
      const headers = this.getAuthHeaders();
      // Single-request bootstrap (entries + holidays + config). The client
      // ETag cache revalidates it to a cached payload on reloads.
      const boot = await this._request('/bootstrap', { headers }, { logoutOn401: true });

      if (!boot || !Array.isArray(boot.entries) || sequence !== this.initSequence || dataVersionAtStart !== this.dataVersion || !this.userId) {
        return;
      }

      this._applyServerState(boot.entries, boot.holidays, boot.config);
      applied = true;
    } catch (e) {
      console.error('[Store] Failed to load data from server:', e);
    } finally {
      if (sequence === this.initSequence) {
        this.isHydrating = false;
      }
      if (!applied) {
        this._notify({ resources: ['hydration'], forceRender: true });
      }
    }
  }

  _notify(changes = {}) {
    const normalizedChanges = {
      resources: [...new Set(changes.resources || [])],
      forceRender: changes.forceRender === true,
    };
    this.listeners.forEach(fn => fn(this.state, normalizedChanges));
    this._schedulePersist();
  }

  _markResourcesChanged(resources = []) {
    const uniqueResources = [...new Set(resources)];
    if (!uniqueResources.length) return uniqueResources;
    this.dataVersion += 1;
    for (const resource of uniqueResources) {
      if (Object.hasOwn(this.resourceVersions, resource)) {
        this.resourceVersions[resource] += 1;
      }
    }
    // No eager cache invalidation: derived reads are stamped with these
    // versions in VersionedMemo and recompute lazily on the next read.
    return uniqueResources;
  }

  // The one mark-then-notify sequence every mutation follows.
  _commit(resources = [], { forceRender = false } = {}) {
    const marked = this._markResourcesChanged(resources);
    this._notify({ resources: marked, forceRender });
    return marked;
  }

  getResourceVersion(resource) {
    return this.resourceVersions[resource] || 0;
  }

  _queueLocalSyncSkip() {
    this.pendingLocalSyncSkips += 1;
  }

  _consumeLocalSyncSkip() {
    if (this.pendingLocalSyncSkips > 0) {
      this.pendingLocalSyncSkips -= 1;
      return true;
    }
    return false;
  }

  _applyServerState(entries, holidays, config, resources = DEFAULT_RESOURCES) {
    const changedResources = [];

    if (resources.includes('entries')) {
      this.state.entries = collapseEntriesByDate(entries);
      changedResources.push('entries');
    }

    if (resources.includes('holidays')) {
      this.state.holidays = holidays;
      this.syncedHolidayYears = yearsInHolidays(holidays);
      changedResources.push('holidays');
    }

    if (resources.includes('config') && config) {
      this.state.profile = { ...DEFAULT_STATE.profile, ...config.profile };
      this.state.settings = { ...DEFAULT_STATE.settings, ...config.settings };
      this.state.signOffs = config.signOffs || {};
      this.holidaySyncStartDate = this.state.profile.startDate || '';
      const oldTheme = this.state.theme;
      this.state.theme = config.theme || 'dark';
      if (oldTheme !== this.state.theme) {
        applyThemeClass(this.state.theme);
      }
      changedResources.push('config');
    }

    this._commit(changedResources);
  }

  // Apply an SSE delta ({entries, deletedEntries, holidays,
  // deletedHolidays, config} from another tab's mutation) without any
  // refetch. Deltas arriving mid-hydration fall back to a full refresh in
  // the SSE handler, since init would otherwise discard partial state.
  //
  // One pass over by-date/by-id maps instead of an upsertEntryForDate copy
  // per entry, and no cache invalidation, persist, or notify when every
  // incoming document already matches state. A batch mutation in another
  // tab arrives as one delta per entry; the SSE handler coalesces the
  // burst into a single call here.
  _applyDelta(changes) {
    if (!changes || typeof changes !== 'object') return;
    const changed = new Set();

    const incomingEntries = Array.isArray(changes.entries) ? changes.entries.filter(entry => entry?.date) : [];
    const deletedEntryIds = Array.isArray(changes.deletedEntries) ? changes.deletedEntries : [];
    if (incomingEntries.length || deletedEntryIds.length) {
      const byDate = new Map();
      const dateById = new Map();
      for (const entry of this.state.entries) {
        if (!entry?.date) continue;
        byDate.set(entry.date, entry);
        if (entry.id) dateById.set(entry.id, entry.date);
      }
      let entriesChanged = false;
      for (const entry of incomingEntries) {
        const existing = byDate.get(entry.date);
        if (existing && shallowEqualDocuments(existing, entry)) continue;
        if (existing?.id && existing.id !== entry.id) dateById.delete(existing.id);
        if (entry.id) {
          const previousDate = dateById.get(entry.id);
          if (previousDate && previousDate !== entry.date && byDate.get(previousDate)?.id === entry.id) {
            byDate.delete(previousDate);
          }
          dateById.set(entry.id, entry.date);
        }
        byDate.set(entry.date, entry);
        entriesChanged = true;
      }
      for (const id of deletedEntryIds) {
        const date = dateById.get(id);
        if (date && byDate.get(date)?.id === id) {
          byDate.delete(date);
          entriesChanged = true;
        }
        dateById.delete(id);
      }
      if (entriesChanged) {
        this.state.entries = [...byDate.values()];
        changed.add('entries');
      }
    }

    const incomingHolidays = Array.isArray(changes.holidays) ? changes.holidays.filter(holiday => holiday?.date) : [];
    const deletedHolidayDates = Array.isArray(changes.deletedHolidays) ? changes.deletedHolidays : [];
    if (incomingHolidays.length || deletedHolidayDates.length) {
      const byDate = new Map(this.state.holidays.filter(holiday => holiday?.date).map(holiday => [holiday.date, holiday]));
      let holidaysChanged = false;
      for (const holiday of incomingHolidays) {
        const existing = byDate.get(holiday.date);
        if (existing && shallowEqualDocuments(existing, holiday)) continue;
        byDate.set(holiday.date, holiday);
        holidaysChanged = true;
      }
      for (const date of deletedHolidayDates) {
        if (byDate.delete(date)) holidaysChanged = true;
      }
      if (holidaysChanged) {
        this.state.holidays = [...byDate.values()];
        this.syncedHolidayYears = yearsInHolidays(this.state.holidays);
        changed.add('holidays');
      }
    }

    if (changed.size) {
      this._commit([...changed]);
    }
    if (changes.config && !this._configMatches(changes.config)) {
      this._applyServerState(this.state.entries, this.state.holidays, changes.config, ['config']);
    }
  }

  _configMatches(config) {
    const current = JSON.stringify({
      profile: this.state.profile,
      settings: this.state.settings,
      theme: this.state.theme,
      signOffs: this.state.signOffs || {},
    });
    const incoming = JSON.stringify({
      profile: { ...DEFAULT_STATE.profile, ...(config.profile || {}) },
      settings: { ...DEFAULT_STATE.settings, ...(config.settings || {}) },
      theme: config.theme || 'dark',
      signOffs: config.signOffs || {},
    });
    return current === incoming;
  }

  async _refreshResources(resources = DEFAULT_RESOURCES) {
    return fetchResources(this, resources);
  }

  _scheduleServerRefresh(resources = DEFAULT_RESOURCES) {
    return scheduleServerRefresh(this, resources);
  }

  async _request(path, options = {}, { logoutOn401 = false } = {}) {
    return apiRequest(path, options, logoutOn401 ? { on401: () => this.logout() } : undefined);
  }

  _handleSyncMessage(data) {
    handleSyncMessage(this, data);
  }

  startPolling() {
    startSyncStream(this);
  }

  stopPolling() {
    stopSyncStream(this);
  }

  subscribe(fn) {
    this.listeners.push(fn);
    return () => { this.listeners = this.listeners.filter(l => l !== fn); };
  }

  // --- Auth ---
  async login(username, password) {
    return sessionLogin(this, username, password, DEFAULT_STATE);
  }

  async register(username, password) {
    return sessionRegister(this, username, password, DEFAULT_STATE);
  }

  async changePassword(currentPassword, newPassword) {
    return sessionChangePassword(this, currentPassword, newPassword);
  }

  logout() {
    sessionLogout(this, DEFAULT_STATE);
  }

  // --- Entries CRUD ---
  async addEntry(entry) {
    entry.id = crypto.randomUUID();
    entry.createdAt = new Date().toISOString();
    // Optimistic apply: paint instantly with client-provided fields, then
    // reconcile with the server-recalculated document. Roll back on error.
    return runOptimistic(this, ['entries'], {
      apply: () => {
        this.state.entries = upsertEntryForDate(this.state.entries, { ...entry });
      },
      rollback: () => {
        this.state.entries = this.state.entries.filter(e => e.id !== entry.id);
      },
      request: () => this._request('/entries', {
        method: 'POST',
        headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(entry),
      }, { logoutOn401: true }),
      reconcile: newEntry => {
        this.state.entries = upsertEntryForDate(this.state.entries, newEntry);
      },
    });
  }

  async updateEntry(id, updates) {
    const index = this.state.entries.findIndex(e => e.id === id);
    if (index === -1) return null;
    const previousEntry = structuredClone(this.state.entries[index]);
    this._pushUndo('update', previousEntry);
    // Optimistic apply; reconciled with the server document on response,
    // rolled back on failure, or replaced by the server copy on 409.
    return runOptimistic(this, ['entries'], {
      apply: () => {
        this.state.entries[index] = { ...this.state.entries[index], ...updates, id };
      },
      rollback: () => {
        const currentIndex = this.state.entries.findIndex(e => e.id === id);
        if (currentIndex === -1) return false;
        this.state.entries[currentIndex] = previousEntry;
      },
      request: () => this._request(`/entries/${id}`, {
        method: 'PUT',
        headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ ...updates, previousState: previousEntry }),
      }, { logoutOn401: true }),
      reconcile: updatedEntry => {
        const currentIndex = this.state.entries.findIndex(e => e.id === id);
        if (currentIndex === -1) {
          this.state.entries = upsertEntryForDate(this.state.entries, updatedEntry);
        } else {
          this.state.entries[currentIndex] = updatedEntry;
        }
      },
      recover: err => {
        if (err.status !== 409 || !err.data?.current) return null;
        const currentIndex = this.state.entries.findIndex(e => e.id === id);
        if (currentIndex === -1) {
          this.state.entries = upsertEntryForDate(this.state.entries, err.data.current);
        } else {
          this.state.entries[currentIndex] = err.data.current;
        }
        return entryConflictError(err, { includeChangedFields: true });
      },
    });
  }

  async deleteEntry(id, { force = false } = {}) {
    const entry = this.state.entries.find(e => e.id === id);
    if (entry) this._pushUndo('delete', structuredClone(entry));
    // Optimistic removal; restored on failure. A missing entry still
    // sends the request, it just has nothing to apply or roll back.
    return runOptimistic(this, ['entries'], {
      apply: () => {
        if (!entry) return false;
        this.state.entries = this.state.entries.filter(e => e.id !== id);
      },
      rollback: () => {
        if (!entry) return false;
        this.state.entries = upsertEntryForDate(this.state.entries, entry);
      },
      request: () => this._request(`/entries/${id}`, {
        method: 'DELETE',
        headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ previousState: entry || null, force }),
      }, { logoutOn401: true }),
      recover: err => {
        if (err.status !== 409 || !err.data?.current) return null;
        this.state.entries = upsertEntryForDate(this.state.entries, err.data.current);
        return entryConflictError(err);
      },
    });
  }

  // --- Derived reads (memoized on resource versions) ---
  _entryIndex() {
    return this._memo.get('entryIndex', '', ['entries'], () => buildEntryIndex(this.state.entries));
  }

  _holidayIndex() {
    return this._memo.get('holidayIndex', '', ['holidays'], () => buildHolidayIndex(this.state.holidays));
  }

  getEntry(id) { return this._entryIndex().byId.get(id) || null; }
  getEntryStatus(entry) { return normalizeEntryStatus(entry); }
  formatStatusLabel(status) { return formatStatusLabel(status); }

  getEntryByDate(date) {
    return this._entryIndex().byDate.get(date) || null;
  }

  getEntryOrStatusByDate(date) {
    return resolveEntryOrStatusByDate({
      date,
      entry: this.getEntryByDate(date),
      holiday: this.isHoliday(date),
      scheduledNonWorkingStatus: getScheduledNonWorkingStatus(date),
      normalizeEntryStatus,
    });
  }

  getActiveEntry() {
    return this.state.entries.find(e =>
      (e.amTimeIn && !e.amTimeOut) || (e.pmTimeIn && !e.pmTimeOut)
    ) || null;
  }

  getClockPhase(date) {
    const entry = this.getEntryByDate(date);
    if (!entry) return { phase: 0, entry: null };
    if (entry.amTimeIn && !entry.amTimeOut) return { phase: 1, entry };
    if (!entry.pmTimeIn) return { phase: 2, entry };
    if (entry.pmTimeIn && !entry.pmTimeOut) return { phase: 3, entry };
    return { phase: 4, entry };
  }

  getEntriesByMonth(year, month) {
    return this._entryIndex().byMonth.get(getYearMonthKey(year, month)) || [];
  }

  getAllEntries() {
    return this._entryIndex().sortedDesc;
  }

  getAllEntriesWithDerivedStatus() {
    return this._memo.get('derivedStatus', '', ['entries'], () =>
      this._entryIndex().sortedDesc.map(entry => ({ ...entry, status: normalizeEntryStatus(entry) })));
  }

  async fetchAuditEvents({ limit = 50 } = {}) {
    return this._request(`/audit?limit=${encodeURIComponent(limit)}`, {
      headers: this.getAuthHeaders(),
    }, { logoutOn401: true });
  }

  async fetchEntries({ dateFrom, dateTo, page, limit } = {}) {
    const params = new URLSearchParams();
    if (dateFrom) params.set('date_from', dateFrom);
    if (dateTo) params.set('date_to', dateTo);
    if (page != null) params.set('page', String(page));
    if (limit != null) params.set('limit', String(limit));
    const query = params.toString();
    return this._request(`/entries${query ? `?${query}` : ''}`, {
      headers: this.getAuthHeaders(),
    }, { logoutOn401: true });
  }

  // --- Profile, settings, theme ---
  // One optimistic shape for every config write: snapshot, mutate, save,
  // and restore the snapshot (and the theme class) on failure.
  async _updateConfig(mutate) {
    const previous = {
      profile: { ...this.state.profile },
      settings: { ...this.state.settings },
      theme: this.state.theme,
    };
    mutate();
    try {
      await this._saveConfig();
    } catch (err) {
      this.state.profile = previous.profile;
      this.state.settings = previous.settings;
      this.state.theme = previous.theme;
      applyThemeClass(previous.theme);
      throw err;
    }
  }

  async updateProfile(p) {
    return this._updateConfig(() => {
      this.state.profile = { ...this.state.profile, ...p };
    });
  }

  async updateSettings(s) {
    return this._updateConfig(() => {
      this.state.settings = { ...this.state.settings, ...s };
    });
  }

  async setTheme(theme) {
    return this._updateConfig(() => {
      this.state.theme = theme;
      applyThemeClass(theme);
    });
  }

  async _saveConfig() {
    this._queueLocalSyncSkip();
    const savedConfig = await this._request('/config', {
      method: 'PUT',
      headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        profile: this.state.profile,
        settings: this.state.settings,
        theme: this.state.theme,
        signOffs: this.state.signOffs || {},
      }),
    }, { logoutOn401: true }).catch(err => {
      this._consumeLocalSyncSkip();
      throw err;
    });
    this.state.profile = { ...DEFAULT_STATE.profile, ...savedConfig.profile };
    this.state.settings = { ...DEFAULT_STATE.settings, ...savedConfig.settings };
    this.state.theme = savedConfig.theme || 'dark';
    this.state.signOffs = savedConfig.signOffs || {};
    applyThemeClass(this.state.theme);

    // Holidays only depend on the OJT start date. Theme/settings saves used
    // to force a holiday refetch on every config write.
    const startDate = savedConfig.profile?.startDate || '';
    if (startDate !== (this.holidaySyncStartDate || '')) {
      await this.refreshHolidays([], { force: true })
        .then(() => { this.holidaySyncStartDate = startDate; })
        .catch(err => {
          console.error('[Store] Failed to refresh holidays after config update:', err);
          return null;
        });
    }

    this._commit(['config']);
  }

  // --- Sign-Offs ---
  async signOffMonth(monthKey, supervisor, remarks = '') {
    return signOffMonth(this, monthKey, supervisor, remarks);
  }

  async retractMonthSignOff(monthKey) {
    return retractMonthSignOff(this, monthKey);
  }

  getMonthSignOff(monthKey) {
    return getMonthSignOff(this, monthKey);
  }

  // --- Holidays ---
  async fetchHolidays(years = []) {
    const normalizedYears = normalizeHolidayYears(years);

    const params = new URLSearchParams();
    if (normalizedYears.length) params.set('years', normalizedYears.join(','));

    return this._request(`/holidays${params.toString() ? `?${params}` : ''}`, {
      headers: this.getAuthHeaders(),
    }, { logoutOn401: true });
  }

  async refreshHolidays(years = [], { force = false } = {}) {
    const normalizedYears = normalizeHolidayYears(years);

    if (!force && normalizedYears.length && normalizedYears.every(year => this.syncedHolidayYears.has(year))) {
      return this.state.holidays;
    }

    const holidays = await this.fetchHolidays(years);
    if (!Array.isArray(holidays)) return null;
    this.state.holidays = holidays;
    if (normalizedYears.length) {
      normalizedYears.forEach(year => this.syncedHolidayYears.add(year));
    } else {
      this.syncedHolidayYears = yearsInHolidays(holidays);
    }
    this._commit(['holidays']);
    return holidays;
  }

  async addHoliday(holiday) {
    if (this.state.holidays.find(x => x.date === holiday.date)) return;
    // Optimistic apply, reconciled with the server document on response.
    return runOptimistic(this, ['holidays'], {
      apply: () => {
        this.state.holidays.push({ ...holiday });
      },
      rollback: () => {
        this.state.holidays = this.state.holidays.filter(x => x.date !== holiday.date);
      },
      request: () => this._request('/holidays', {
        method: 'POST',
        headers: this.getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(holiday),
      }, { logoutOn401: true }),
      reconcile: newHoliday => {
        const index = this.state.holidays.findIndex(x => x.date === holiday.date);
        if (index !== -1) this.state.holidays[index] = newHoliday;
      },
    });
  }

  async removeHoliday(date) {
    const removed = this.state.holidays.find(h => h.date === date) || null;
    return runOptimistic(this, ['holidays'], {
      apply: () => {
        this.state.holidays = this.state.holidays.filter(h => h.date !== date);
      },
      rollback: () => {
        if (!removed) return false;
        this.state.holidays.push(removed);
      },
      request: () => this._request(`/holidays/${date}`, {
        method: 'DELETE',
        headers: this.getAuthHeaders(),
      }, { logoutOn401: true }),
    });
  }

  async restoreHoliday(snapshot) {
    return restoreHoliday(this, snapshot);
  }

  async restoreConfig(snapshot) {
    return restoreConfig(this, snapshot);
  }

  getHolidaysInMonth(year, month) {
    return this._holidayIndex().byMonth.get(getYearMonthKey(year, month)) || [];
  }

  isHoliday(date) { return this._holidayIndex().byDate.get(date) || null; }

  // --- Undo ---
  _pushUndo(action, data) {
    this.undoStack.push({ action, data, ts: Date.now() });
    if (this.undoStack.length > 30) this.undoStack.shift();
  }

  async undo() {
    const last = this.undoStack.pop();
    if (!last) return false;
    if (last.action === 'delete') {
      await this.addEntry(last.data);
    } else if (last.action === 'update') {
      await this.updateEntry(last.data.id, last.data);
    }
    return true;
  }

  canUndo() { return this.undoStack.length > 0; }

  // --- Computed Stats ---
  _getSummaryStats() {
    return this._memo.get('summaryStats', '', ['entries'], () =>
      computeSummaryStats(this.state.entries, normalizeEntryStatus));
  }

  _getTrendData() {
    return this._memo.get('trendData', '', ['entries'], () =>
      computeTrendData(this.state.entries, getWeekStartKey));
  }

  getTotalHours() { return this._getSummaryStats().totalHours; }
  getTotalOvertime() { return this._getSummaryStats().totalOvertime; }
  getTotalLateMinutes() { return this._getSummaryStats().totalLateMinutes; }
  getTotalUndertimeMinutes() { return this._getSummaryStats().totalUndertimeMinutes; }
  getRequiredHours() { return this.state.settings.requiredHours; }
  getRemainingHours() { return Math.max(0, this.getRequiredHours() - this.getTotalHours()); }
  getProgress() { const r = this.getRequiredHours(); return r === 0 ? 0 : Math.min(100, (this.getTotalHours() / r) * 100); }
  getDaysAttended() { return this._getSummaryStats().daysAttended; }
  getMonthlyTrendData() { return this._getTrendData().monthly; }
  getWeeklyTrendData() { return this._getTrendData().weekly; }

  getStatusSummary(year, month) {
    return this._memo.get('statusSummary', `${year ?? ''}:${month ?? ''}`, ['entries', 'holidays'], () => {
      const entries = year != null ? this.getEntriesByMonth(year, month) : this.state.entries;
      const holidays = year != null ? this.getHolidaysInMonth(year, month) : this.state.holidays;
      return computeStatusSummary({
        entries,
        holidays,
        normalizeEntryStatus,
        getEntryByDate: date => this.getEntryByDate(date),
      });
    });
  }

  getAttendanceSummary(year, month) {
    return this._memo.get('attendanceSummary', `${year ?? ''}:${month ?? ''}`, ['entries', 'holidays'], () => {
      const entries = year != null ? this.getEntriesByMonth(year, month) : this.state.entries;
      return computeAttendanceSummary({
        entries,
        normalizeEntryStatus,
        statusSummary: this.getStatusSummary(year, month),
      });
    });
  }

  getCompletionEstimate() {
    return computeCompletionEstimate(this.getCompletionForecast());
  }

  getCompletionForecast(today = toLocalDateString(new Date())) {
    return this._memo.get('forecast', today, ['entries', 'holidays', 'config'], () =>
      this._computeCompletionForecast(today));
  }

  _computeCompletionForecast(today) {
    return computeCompletionForecast({
      today,
      requiredHours: this.getRequiredHours(),
      entries: this.state.entries,
      holidays: this.state.holidays,
      resolveStatus: normalizeEntryStatus,
      isWorkday: isScheduledWorkday,
      isExcluded: status => NON_WORKING_STATUSES.has(status) && status !== 'absent',
    });
  }

  getCurrentWeekHours(now = new Date()) {
    const dayOfWeek = now.getDay();
    const monday = new Date(now);
    monday.setDate(now.getDate() - (dayOfWeek === 0 ? 6 : dayOfWeek - 1));
    const mondayStr = toLocalDateString(monday);
    return this._memo.get('currentWeekHours', mondayStr, ['entries'], () =>
      computeCurrentWeekHours(this.state.entries, normalizeEntryStatus, now));
  }

  getDataQualityAlerts() {
    return this._memo.get('dataQualityAlerts', '', ['entries'], () =>
      computeDataQualityAlerts(this.getAllEntriesWithDerivedStatus()));
  }

  getActivityTemplates() {
    return getActivityTemplates();
  }

  saveActivityTemplate(template) {
    return saveActivityTemplate(template);
  }

  deleteActivityTemplate(id) {
    return deleteActivityTemplate(id);
  }

  async applyTemplateToDates(templateId, dates = [], options = {}) {
    return applyTemplateToDates(this, templateId, dates, options);
  }

  findPreviousWorkingEntry(date) {
    return findPreviousWorkingEntry(this, date);
  }

  async reusePreviousWorkingDay(date, options = {}) {
    return reusePreviousWorkingDay(this, date, options);
  }

  async batchUpdateStatuses(dates = [], status, options = {}) {
    return batchUpdateStatuses(this, dates, status, options);
  }

  getSummaryPack({ dateFrom, dateTo } = {}) {
    return this._memo.get('summaryPack', `${dateFrom || ''}:${dateTo || ''}`, ['entries'], () =>
      computeSummaryPack({
        entriesWithDerivedStatus: this.getAllEntriesWithDerivedStatus(),
        dateFrom,
        dateTo,
      }));
  }

  // --- Data Management ---
  exportData() {
    return exportData(this);
  }

  async previewImport(json) {
    return previewImport(this, json);
  }

  async importData(json) {
    return importData(this, json);
  }

  async restoreEntry(snapshot) {
    return restoreEntry(this, snapshot);
  }

  async restoreStateSnapshot(snapshot) {
    return restoreStateSnapshot(this, snapshot);
  }

  async forceDeleteEntry(id) {
    return this.deleteEntry(id, { force: true });
  }

  async clearAllData() {
    return clearAllData(this, DEFAULT_STATE);
  }
}

export const store = new Store();
