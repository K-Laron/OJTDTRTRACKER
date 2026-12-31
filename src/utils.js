import { store } from './store.js';
import { getScheduleSegments, getScheduledWorkWindow } from '../shared/work-schedule.js';
import {
  calculateEntryHours,
  calculateHours,
  calculateLate,
  calculateUndertime,
  parseTimeStrict,
} from '../shared/time.js';

export {
  calculateEntryHours,
  calculateHours,
  calculateLate,
  calculateUndertime,
};

export function parseTime(t) {
  return parseTimeStrict(t);
}

export function formatTimeMins(mins) {
  if (mins == null) return '--:--';
  const h = Math.floor(mins / 60), m = mins % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function fmtTimeStr(t) {
  if (!t) return '--';
  const format = store.state.settings.timeFormat || '12h';
  if (format === '24h') return t;
  
  const parsed = parseTimeStrict(t);
  if (parsed == null) return '--';
  let h = Math.floor(parsed / 60);
  const m = parsed % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${String(m).padStart(2, '0')} ${ampm}`;
}

// --- Display Formatting ---
// Intl formatters are constructed once and reused. Calling
// toLocaleDateString per row builds a fresh formatter internally on every
// call, and date labels repeat across renders, so results are memoized by
// date string (bounded; a clear just recomputes).
const DATE_FORMATTERS = {
  date: new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'short', day: 'numeric' }),
  dateLong: new Intl.DateTimeFormat('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }),
  dayShort: new Intl.DateTimeFormat('en-US', { weekday: 'short' }),
  dayLong: new Intl.DateTimeFormat('en-US', { weekday: 'long' }),
  monthDay: new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }),
};
const dateLabelCache = new Map();

function formatDateLabel(kind, d) {
  const cacheKey = `${kind}|${d}`;
  const cached = dateLabelCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const parsed = new Date(d + 'T00:00:00');
  const label = Number.isNaN(parsed.getTime()) ? 'Invalid Date' : DATE_FORMATTERS[kind].format(parsed);
  if (dateLabelCache.size >= 4096) dateLabelCache.clear();
  dateLabelCache.set(cacheKey, label);
  return label;
}

export function fmtHours(h) {
  if (!h && h !== 0) return '0h';
  const hrs = Math.floor(h), mins = Math.round((h - hrs) * 60);
  return mins === 0 ? `${hrs}h` : `${hrs}h ${mins}m`;
}

export function fmtMinutes(m) {
  if (!m) return '0m';
  const h = Math.floor(m / 60), mins = m % 60;
  if (h === 0) return `${mins}m`;
  return mins === 0 ? `${h}h` : `${h}h ${mins}m`;
}

export function fmtDate(d) {
  return formatDateLabel('date', d);
}

export function fmtDateLong(d) {
  return formatDateLabel('dateLong', d);
}

export function getDayName(d) {
  return formatDateLabel('dayShort', d);
}

export function getFullDayName(d) {
  return formatDateLabel('dayLong', d);
}

export function formatOvertimeDuration(hours, { blankZero = false } = {}) {
  const totalMinutes = Math.round((Number(hours) || 0) * 60);
  if (totalMinutes <= 0) return blankZero ? '' : '0 min';

  const hrs = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  if (hrs === 0) return `${mins} min`;
  if (mins === 0) return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'}`;
  return `${hrs} ${hrs === 1 ? 'hr' : 'hrs'} ${mins} min`;
}

// --- Schedule display ---
export function formatScheduleWindow(schedule = {}) {
  if (schedule.isSplit) {
    const am = `${fmtTimeStr(schedule.amTimeIn)} - ${fmtTimeStr(schedule.amTimeOut)}`;
    const pm = `${fmtTimeStr(schedule.pmTimeIn)} - ${fmtTimeStr(schedule.pmTimeOut)}`;
    return `${am} / ${pm}`;
  }
  return `${fmtTimeStr(schedule.expectedTimeIn)} - ${fmtTimeStr(schedule.expectedTimeOut)}`;
}

function formatDateRangeLabel(startDate, endDate) {
  const label = (value) => formatDateLabel('monthDay', value);
  return startDate === endDate ? label(startDate) : `${label(startDate)}-${label(endDate)}`;
}

export function formatScheduleSummary(dateFrom, dateTo, settings = store.state.settings) {
  const segments = getScheduleSegments(dateFrom, dateTo, settings, { workdaysOnly: true });
  if (segments.length <= 1) {
    return formatScheduleWindow(segments[0] || getScheduledWorkWindow(dateFrom, settings));
  }

  return segments
    .map(segment => `${formatScheduleWindow(segment)} (${formatDateRangeLabel(segment.startDate, segment.endDate)})`)
    .join('; ');
}

export const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];

export function toLocalDateString(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function getCurrentDate() { return toLocalDateString(new Date()); }

export function getCurrentTime() {
  const n = new Date();
  return `${String(n.getHours()).padStart(2,'0')}:${String(n.getMinutes()).padStart(2,'0')}`;
}

export function getDaysInMonth(y, m) { return new Date(y, m + 1, 0).getDate(); }

// --- Toast Notifications ---
export function toast(msg, type = 'success') {
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, 3000);
}

export function requestRender() {
  document.dispatchEvent(new CustomEvent('app:rerender'));
}

// --- HTML escaping ---
// All user-controlled text must pass through one of these before it enters
// an innerHTML template. escapeHtml covers element content;
// escapeAttr also covers double-quoted attribute values.
const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, ch => HTML_ESCAPES[ch]);
}

export function escapeAttr(value) {
  return escapeHtml(value);
}

// --- Modal ---
// `html` is trusted markup built by page code. Interpolate user data only
// through escapeHtml/escapeAttr above.
export function openModal(html) {
  closeModal();
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `<div class="modal">${html}</div>`;
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));
  overlay.addEventListener('click', e => { if (e.target === overlay) closeModal(); });
  const esc = e => { if (e.key === 'Escape') { closeModal(); document.removeEventListener('keydown', esc); } };
  document.addEventListener('keydown', esc);
  return overlay;
}

export function closeModal() {
  const o = document.querySelector('.modal-overlay');
  if (o) {
    o.classList.remove('show');
    setTimeout(() => {
      o.remove();
      document.dispatchEvent(new CustomEvent('modal-closed'));
    }, 300);
  }
}

// --- Confirm Dialog ---
export function confirmDialog(msg) {
  return new Promise(resolve => {
    const overlay = openModal(`
      <div class="modal-header"><h3>Confirm</h3></div>
      <div class="modal-body"><p>${escapeHtml(msg)}</p></div>
      <div class="modal-footer">
        <button class="btn btn-ghost" id="confirm-no">Cancel</button>
        <button class="btn btn-danger" id="confirm-yes">Confirm</button>
      </div>
    `);
    overlay.querySelector('#confirm-yes').onclick = () => { closeModal(); resolve(true); };
    overlay.querySelector('#confirm-no').onclick = () => { closeModal(); resolve(false); };
  });
}

// --- SVG Icons ---
export const ICONS = {
  dashboard: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  clock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>',
  document: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>',
  chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  edit: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 4H4a2 2 0 00-2 2v14a2 2 0 002 2h14a2 2 0 002-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 013 3L12 15l-4 1 1-4 9.5-9.5z"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6m3 0V4a2 2 0 012-2h4a2 2 0 012 2v2"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>',
  printer: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 6 2 18 2 18 9"/><path d="M6 18H4a2 2 0 01-2-2v-5a2 2 0 012-2h16a2 2 0 012 2v5a2 2 0 01-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  x: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  filter: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
  upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 01-2 2H5a2 2 0 01-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
  user: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 00-4-4H8a4 4 0 00-4-4v2"/><circle cx="12" cy="7" r="4"/></svg>',
  lock: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0110 0v4"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>',
  eyeOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0112 20c-7 0-11-8-11-8a18.45 18.45 0 013.06-4.39M9.9 4.24A9.12 9.12 0 0112 4c7 0 11 8 11 8a18.5 18.5 0 01-2.16 3.19m-6.72-1.07a3 3 0 11-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>',
};
