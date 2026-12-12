import { exportEtagMap, importEtagMap } from '../api/client.js';
import { startPolling, stopPolling } from './store-realtime.js';
import { yearsInHolidays } from './store-derived.js';

const API_BASE = '/api';
// Local-first cache: the last synced state per user, persisted to
// localStorage so a reload paints instantly from disk while the bootstrap
// revalidates in the background (304 when nothing changed server-side).
const LOCAL_CACHE_PREFIX = 'dtr_cache_v1_';
const LOCAL_CACHE_SCHEMA = 1;

export function applyThemeClass(theme) {
  document.body.className = theme === 'light' ? 'light-theme' : '';
}

export function loadLocalCache(store, defaultState) {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_PREFIX + store.userId);
    if (!raw) return false;
    const blob = JSON.parse(raw);
    if (blob?.schema !== LOCAL_CACHE_SCHEMA || blob.userId !== store.userId) return false;
    if (!Array.isArray(blob.entries) || !Array.isArray(blob.holidays)) return false;
    store.state.entries = blob.entries;
    store.state.holidays = blob.holidays;
    store.state.profile = { ...defaultState.profile, ...(blob.profile || {}) };
    store.state.settings = { ...defaultState.settings, ...(blob.settings || {}) };
    store.state.signOffs = blob.signOffs || {};
    store.state.theme = blob.theme || 'dark';
    if (store.state.theme === 'light') document.body.className = 'light-theme';
    store.holidaySyncStartDate = store.state.profile.startDate || '';
    store.syncedHolidayYears = yearsInHolidays(blob.holidays);
    importEtagMap(blob.etags);
    return true;
  } catch {
    return false;
  }
}

export function schedulePersist(store) {
  if (!store.userId || !store.authToken) return;
  cancelScheduledPersist(store);
  // Defer the stringify/write to idle time so it never competes with the
  // render that triggered it.
  if (globalThis.requestIdleCallback) {
    store._persistIdle = true;
    store._persistTimer = globalThis.requestIdleCallback(() => persistLocalCache(store), { timeout: 1000 });
  } else {
    store._persistIdle = false;
    store._persistTimer = setTimeout(() => persistLocalCache(store), 200);
    store._persistTimer?.unref?.();
  }
}

export function cancelScheduledPersist(store) {
  if (store._persistTimer == null) return;
  if (store._persistIdle && globalThis.cancelIdleCallback) {
    globalThis.cancelIdleCallback(store._persistTimer);
  } else {
    clearTimeout(store._persistTimer);
  }
  store._persistTimer = null;
  store._persistIdle = false;
}

export function persistLocalCache(store) {
  store._persistTimer = null;
  store._persistIdle = false;
  if (!store.userId || !store.authToken) return;
  try {
    localStorage.setItem(LOCAL_CACHE_PREFIX + store.userId, JSON.stringify({
      schema: LOCAL_CACHE_SCHEMA,
      userId: store.userId,
      savedAt: Date.now(),
      entries: store.state.entries,
      holidays: store.state.holidays,
      profile: store.state.profile,
      settings: store.state.settings,
      theme: store.state.theme,
      signOffs: store.state.signOffs,
      etags: exportEtagMap(store.userId),
    }));
  } catch {
    // Quota or unavailable storage: persistence is best-effort.
  }
}

export async function login(store, username, password, defaultState) {
  const data = await store._request('/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  setAuth(store, data.userId, data.username, data.authToken, defaultState);
}

export async function register(store, username, password, defaultState) {
  const data = await store._request('/auth/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  setAuth(store, data.userId, data.username, data.authToken, defaultState);
}

export async function changePassword(store, currentPassword, newPassword) {
  const result = await store._request('/auth/change-password', {
    method: 'POST',
    headers: { ...store.getAuthHeaders(), 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword, newPassword }),
  });
  // The server rotates the session token on password change. Adopt the
  // replacement so this tab stays signed in while other copies die.
  if (result?.authToken) {
    store.authToken = result.authToken;
    try { localStorage.setItem('dtr_auth_token', result.authToken); } catch {}
    stopPolling(store);
    startPolling(store);
  }
  return result;
}

export function setAuth(store, id, name, authToken, defaultState) {
  store.userId = id;
  store.username = name;
  store.authToken = authToken;
  localStorage.setItem('dtr_user_id', id);
  localStorage.setItem('dtr_username', name);
  localStorage.setItem('dtr_auth_token', authToken);
  store._markResourcesChanged(['auth']);
  store._loadedFromCache = loadLocalCache(store, defaultState);
  store.init();
  startPolling(store);
  // Trigger navigation and ensure re-render
  window.location.hash = '#/';
  window.dispatchEvent(new Event('hashchange'));
}

export function logout(store, defaultState) {
  // Revoke the server-side session first. Local cleanup runs either
  // way, and a 401 from an already-dead token is ignored.
  if (store.userId && store.authToken && !store._loggingOut) {
    store._loggingOut = true;
    try {
      fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: store.getAuthHeaders(),
      }).catch(() => {}).finally(() => { store._loggingOut = false; });
    } catch {
      store._loggingOut = false;
    }
  }
  stopPolling(store);
  cancelScheduledPersist(store);
  if (store.userId) {
    try { localStorage.removeItem(LOCAL_CACHE_PREFIX + store.userId); } catch {}
  }
  store.userId = null;
  store.username = null;
  store.authToken = null;
  localStorage.removeItem('dtr_user_id');
  localStorage.removeItem('dtr_username');
  localStorage.removeItem('dtr_auth_token');
  store.state = structuredClone(defaultState);
  store.syncedHolidayYears = new Set();
  store.holidaySyncStartDate = null;
  document.body.className = '';
  store.isHydrating = false;
  store._commit(['entries', 'holidays', 'config', 'auth'], { forceRender: true });
  window.dispatchEvent(new Event('hashchange'));
}
