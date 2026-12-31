import { store } from '../store.js';
import { request as apiRequest } from '../api/client.js';
import { closeModal, fmtDate, fmtHours, fmtMinutes, fmtTimeStr, MONTHS, openModal, toast, ICONS, requestRender, escapeHtml } from '../utils.js';

let activeTab = 'overview';
let auditEvents = [];
let auditLoading = false;
let auditError = '';
let auditLoaded = false;

function formatAuditTimestamp(value) {
  if (!value) return '--';
  return new Date(value).toLocaleString('en-PH', { timeZone: 'Asia/Manila' });
}

function renderOverview() {
  const totalHrs = store.getTotalHours();
  const totalOT = store.getTotalOvertime();
  const totalLate = store.getTotalLateMinutes();
  const totalUT = store.getTotalUndertimeMinutes();
  const days = store.getDaysAttended();
  const avgHrs = days > 0 ? totalHrs / days : 0;
  const statuses = store.getStatusSummary();
  const alerts = store.getDataQualityAlerts();

  return `
    <div class="card-grid card-grid-3 mb-6">
      <div class="stat-card primary"><div class="stat-label">Total Hours</div><div class="stat-value">${totalHrs.toFixed(1)}h</div></div>
      <div class="stat-card accent"><div class="stat-label">Avg Hours/Day</div><div class="stat-value">${avgHrs.toFixed(1)}h</div></div>
      <div class="stat-card info"><div class="stat-label">Days Attended</div><div class="stat-value">${days}</div></div>
    </div>
    <div class="card-grid card-grid-2 mb-6">
      <div class="card">
        <div class="card-header"><h3>Time Summary</h3></div>
        <div class="progress-details">
          <div class="detail-row"><span class="detail-label">Total Overtime</span><span class="detail-value text-warning">${fmtHours(totalOT)}</span></div>
          <div class="detail-row"><span class="detail-label">Total Late</span><span class="detail-value text-danger">${fmtMinutes(totalLate)}</span></div>
          <div class="detail-row"><span class="detail-label">Total Undertime</span><span class="detail-value text-danger">${fmtMinutes(totalUT)}</span></div>
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h3>Status Summary</h3></div>
        <div class="progress-details">
          <div class="detail-row"><span class="detail-label">Present</span><span class="detail-value">${statuses.present}</span></div>
          <div class="detail-row"><span class="detail-label">Leave / Vacation</span><span class="detail-value">${statuses.leave + statuses.vacation}</span></div>
          <div class="detail-row"><span class="detail-label">Holiday</span><span class="detail-value">${statuses.holiday}</span></div>
          <div class="detail-row"><span class="detail-label">No OJT / Absent</span><span class="detail-value">${statuses.no_ojt + statuses.absent}</span></div>
        </div>
      </div>
    </div>
    <div class="card">
      <div class="card-header"><h3>Data Quality</h3></div>
      ${alerts.length ? `<div class="progress-details">${alerts.slice(0, 8).map(alert => `<div class="detail-row"><span class="detail-label">${fmtDate(alert.date)}</span><span class="detail-value">${escapeHtml(alert.message)}</span></div>`).join('')}</div>` : '<div class="empty-state"><h4>No current data-quality warnings</h4></div>'}
    </div>
  `;
}

function renderSummaryPack() {
  const entries = store.getAllEntriesWithDerivedStatus();
  const dateFrom = entries.length ? entries[entries.length - 1].date : undefined;
  const dateTo = entries.length ? entries[0].date : undefined;
  const pack = store.getSummaryPack({ dateFrom, dateTo });

  return `
    <div class="card mb-6">
      <div class="card-header"><h3>Summary Pack</h3></div>
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">Range</span><span class="detail-value">${dateFrom ? `${fmtDate(dateFrom)} to ${fmtDate(dateTo)}` : '--'}</span></div>
        <div class="detail-row"><span class="detail-label">Hours</span><span class="detail-value">${fmtHours(pack.totalHours)}</span></div>
        <div class="detail-row"><span class="detail-label">Overtime</span><span class="detail-value">${fmtHours(pack.totalOvertime)}</span></div>
        <div class="detail-row"><span class="detail-label">Late</span><span class="detail-value">${fmtMinutes(pack.totalLate)}</span></div>
        <div class="detail-row"><span class="detail-label">Undertime</span><span class="detail-value">${fmtMinutes(pack.totalUndertime)}</span></div>
        <div class="detail-row"><span class="detail-label">Narrative</span><span class="detail-value">${escapeHtml(pack.narrative)}</span></div>
      </div>
    </div>
    <div class="card-grid card-grid-2 mb-6">
      <div class="card">
        <div class="card-header"><h3>Attendance By Status</h3></div>
        <div class="progress-details">
          ${Object.entries(pack.statuses).map(([status, count]) => `<div class="detail-row"><span class="detail-label">${store.formatStatusLabel(status)}</span><span class="detail-value">${count}</span></div>`).join('')}
        </div>
      </div>
      <div class="card">
        <div class="card-header"><h3>Activity Highlights</h3></div>
        ${pack.highlights.length ? `<div class="progress-details">${pack.highlights.map(item => `<div class="detail-row"><span class="detail-label">${escapeHtml(item.activity)}</span><span class="detail-value">${item.count}</span></div>`).join('')}</div>` : '<div class="empty-state"><h4>No recurring activities yet</h4></div>'}
      </div>
    </div>
  `;
}

function renderMonthly() {
  const data = store.getMonthlyTrendData();
  const keys = Object.keys(data).sort();
  if (!keys.length) return '<div class="card"><div class="empty-state"><h4>No monthly data yet</h4></div></div>';

  const maxHrs = Math.max(...keys.map(k => data[k].hours), 1);

  return `
    <div class="card mb-6">
      <div class="card-header"><h3>Monthly Hours</h3></div>
      <div class="bar-chart">
        ${keys.map(k => {
          const pct = (data[k].hours / maxHrs) * 100;
          const [y, m] = k.split('-');
          return `<div class="bar-col">
            <div class="bar-value">${data[k].hours.toFixed(0)}h</div>
            <div class="bar" style="height:${Math.max(pct, 2)}%"></div>
            <div class="bar-label">${MONTHS[parseInt(m) - 1]?.slice(0, 3)} ${y.slice(2)}</div>
          </div>`;
        }).join('')}
      </div>
    </div>
    <div class="card">
      <div class="card-header"><h3>Monthly Breakdown</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Month</th><th>Days</th><th>Hours</th><th>Overtime</th><th>Late</th><th>Undertime</th></tr></thead>
          <tbody>
            ${keys.map(k => `<tr>
              <td>${MONTHS[parseInt(k.split('-')[1]) - 1]} ${k.split('-')[0]}</td>
              <td>${data[k].days}</td>
              <td class="font-mono">${data[k].hours.toFixed(1)}h</td>
              <td class="font-mono">${fmtHours(data[k].ot)}</td>
              <td class="font-mono">${fmtMinutes(data[k].late)}</td>
              <td class="font-mono">${fmtMinutes(data[k].undertime)}</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderWeekly() {
  const data = store.getWeeklyTrendData();
  const keys = Object.keys(data).sort().slice(-12);
  if (!keys.length) return '<div class="card"><div class="empty-state"><h4>No weekly data yet</h4></div></div>';

  const maxHrs = Math.max(...keys.map(k => data[k].hours), 1);

  return `
    <div class="card">
      <div class="card-header"><h3>Weekly Hours (Last 12 Weeks)</h3></div>
      <div class="bar-chart">
        ${keys.map(k => {
          const pct = (data[k].hours / maxHrs) * 100;
          const d = new Date(k + 'T00:00:00');
          const label = `${d.getMonth() + 1}/${d.getDate()}`;
          return `<div class="bar-col">
            <div class="bar-value">${data[k].hours.toFixed(0)}h</div>
            <div class="bar" style="height:${Math.max(pct, 2)}%"></div>
            <div class="bar-label">${label}</div>
          </div>`;
        }).join('')}
      </div>
    </div>
  `;
}

function renderActivity() {
  if (auditLoading) {
    return '<div class="card"><div class="empty-state"><h4>Loading activity...</h4></div></div>';
  }

  if (auditError) {
    return `<div class="card"><div class="empty-state"><h4>Activity unavailable</h4><p>${escapeHtml(auditError)}</p></div></div>`;
  }

  if (!auditEvents.length) {
    return '<div class="card"><div class="empty-state"><h4>No activity yet</h4><p>Changes will appear here as you use the tracker.</p></div></div>';
  }

  return `
    <div class="card">
      <div class="card-header"><h3>Recent Activity</h3></div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>When</th><th>Entity</th><th>Action</th><th>Details</th><th>Actions</th></tr></thead>
          <tbody>
            ${auditEvents.map((event, index) => `<tr>
              <td>${formatAuditTimestamp(event.ts)}</td>
              <td>${escapeHtml(event.entity || '--')}</td>
              <td>${escapeHtml(event.action || '--')}</td>
              <td>${escapeHtml(getAuditDetails(event))}</td>
              <td>
                <div class="table-actions">
                  <button class="btn-icon btn-audit-view" data-index="${index}" title="View">${ICONS.document}</button>
                  ${getQuickRestoreVersion(event) ? `<button class="btn-icon btn-audit-restore" data-index="${index}" title="Restore">${ICONS.clock}</button>` : ''}
                </div>
              </td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function getAuditDetails(event) {
  if (event.after?.date) return event.after.date;
  if (event.before?.date) return event.before.date;
  if (event.after?.deferred) return `${event.after.entriesCount} entries / ${event.after.holidaysCount} holidays`;
  if (event.before?.deferred) return `${event.before.entriesCount} entries / ${event.before.holidaysCount} holidays`;
  if (Array.isArray(event.after?.entries)) return `${event.after.entries.length} entries / ${event.after.holidays.length} holidays`;
  if (Array.isArray(event.before?.entries)) return `${event.before.entries.length} entries / ${event.before.holidays.length} holidays`;
  if (event.after?.profile || event.before?.profile) return event.after?.profile?.name || event.before?.profile?.name || 'Config change';
  if (event.meta?.mergedFields?.length) return `Merged fields: ${event.meta.mergedFields.join(', ')}`;
  return '--';
}

function getQuickRestoreVersion(event) {
  if (getVersionSnapshot(event, 'after')) return 'after';
  if (getVersionSnapshot(event, 'before')) return 'before';
  return null;
}

function getVersionSnapshot(event, version) {
  return event?.[version] || null;
}

function canRestoreVersion(event, version) {
  const snapshot = getVersionSnapshot(event, version);
  if (!snapshot) return false;
  return ['entry', 'holiday', 'config', 'import'].includes(event.entity);
}

function renderSnapshotBlock(label, snapshot, entity) {
  return `
    <div class="card" style="margin-top:12px">
      <div class="card-header"><h3>${label}</h3></div>
      ${snapshot ? renderSnapshotDetails(snapshot, entity) : '<div class="empty-state"><p>No snapshot</p></div>'}
    </div>
  `;
}

function renderSnapshotDetails(snapshot, entity) {
  if (entity === 'entry') {
    return `
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">Date</span><span class="detail-value">${fmtDate(snapshot.date)}</span></div>
        <div class="detail-row"><span class="detail-label">AM</span><span class="detail-value">${fmtTimeStr(snapshot.amTimeIn)} - ${fmtTimeStr(snapshot.amTimeOut)}</span></div>
        <div class="detail-row"><span class="detail-label">PM</span><span class="detail-value">${fmtTimeStr(snapshot.pmTimeIn)} - ${fmtTimeStr(snapshot.pmTimeOut)}</span></div>
        <div class="detail-row"><span class="detail-label">Hours</span><span class="detail-value">${snapshot.hoursRendered != null ? fmtHours(snapshot.hoursRendered) : '--'}</span></div>
        <div class="detail-row"><span class="detail-label">Activities</span><span class="detail-value">${escapeHtml(snapshot.activities || '--')}</span></div>
        <div class="detail-row"><span class="detail-label">Remarks</span><span class="detail-value">${escapeHtml(snapshot.remarks || '--')}</span></div>
      </div>
    `;
  }

  if (entity === 'holiday') {
    return `
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">Date</span><span class="detail-value">${fmtDate(snapshot.date)}</span></div>
        <div class="detail-row"><span class="detail-label">Name</span><span class="detail-value">${escapeHtml(snapshot.name)}</span></div>
        <div class="detail-row"><span class="detail-label">Type</span><span class="detail-value">${escapeHtml(snapshot.type)}</span></div>
      </div>
    `;
  }

  if (entity === 'config') {
    return `
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">Profile</span><span class="detail-value">${escapeHtml(snapshot.profile?.name || '--')}</span></div>
        <div class="detail-row"><span class="detail-label">Theme</span><span class="detail-value">${escapeHtml(snapshot.theme || '--')}</span></div>
        <div class="detail-row"><span class="detail-label">Expected Time In</span><span class="detail-value">${fmtTimeStr(snapshot.settings?.expectedTimeIn)}</span></div>
        <div class="detail-row"><span class="detail-label">Expected Time Out</span><span class="detail-value">${fmtTimeStr(snapshot.settings?.expectedTimeOut)}</span></div>
        <div class="detail-row"><span class="detail-label">Required Hours</span><span class="detail-value">${snapshot.settings?.requiredHours ?? '--'}</span></div>
      </div>
    `;
  }

  if (entity === 'import') {
    const entriesCount = snapshot.deferred ? snapshot.entriesCount ?? 0 : snapshot.entries?.length ?? 0;
    const holidaysCount = snapshot.deferred ? snapshot.holidaysCount ?? 0 : snapshot.holidays?.length ?? 0;
    return `
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">Entries</span><span class="detail-value">${entriesCount}</span></div>
        <div class="detail-row"><span class="detail-label">Holidays</span><span class="detail-value">${holidaysCount}</span></div>
        <div class="detail-row"><span class="detail-label">Profile</span><span class="detail-value">${escapeHtml(snapshot.profile?.name || snapshot.profileName || '--')}</span></div>
        <div class="detail-row"><span class="detail-label">Theme</span><span class="detail-value">${escapeHtml(snapshot.theme || '--')}</span></div>
      </div>
    `;
  }

  return `<pre style="white-space:pre-wrap">${escapeHtml(JSON.stringify(snapshot, null, 2))}</pre>`;
}

async function restoreAuditVersion(event, version) {
  const snapshot = getVersionSnapshot(event, version);
  if (!snapshot) throw new Error('No snapshot available to restore');

  if (event.entity === 'entry') {
    await store.restoreEntry(snapshot);
    return;
  }
  if (event.entity === 'holiday') {
    await store.restoreHoliday(snapshot);
    return;
  }
  if (event.entity === 'config') {
    await store.restoreConfig(snapshot);
    return;
  }
  if (event.entity === 'import') {
    await store.restoreStateSnapshot(snapshot);
    return;
  }

  throw new Error('Unsupported audit restore target');
}

function renderAuditPreview(event) {
  return `
    <div class="modal-header">
      <h3>Activity Details</h3>
      <button class="btn-icon modal-close-btn">${ICONS.x}</button>
    </div>
    <div class="modal-body">
      <div class="progress-details">
        <div class="detail-row"><span class="detail-label">When</span><span class="detail-value">${formatAuditTimestamp(event.ts)}</span></div>
        <div class="detail-row"><span class="detail-label">Entity</span><span class="detail-value">${escapeHtml(event.entity || '--')}</span></div>
        <div class="detail-row"><span class="detail-label">Action</span><span class="detail-value">${escapeHtml(event.action || '--')}</span></div>
        ${event.meta?.mergedFields?.length ? `<div class="detail-row"><span class="detail-label">Merged Fields</span><span class="detail-value">${escapeHtml(event.meta.mergedFields.join(', '))}</span></div>` : ''}
        ${typeof event.meta?.transactional === 'boolean' ? `<div class="detail-row"><span class="detail-label">Transactional</span><span class="detail-value">${event.meta.transactional ? 'Yes' : 'No'}</span></div>` : ''}
      </div>
      ${renderSnapshotBlock('Before', event.before, event.entity)}
      ${renderSnapshotBlock('After', event.after, event.entity)}
    </div>
    <div class="modal-footer">
      <button class="btn btn-ghost modal-cancel-btn">Close</button>
      ${canRestoreVersion(event, 'before') ? `<button class="btn btn-secondary" id="audit-restore-before">Restore Before</button>` : ''}
      ${canRestoreVersion(event, 'after') ? `<button class="btn btn-primary" id="audit-restore-after">Restore After</button>` : ''}
    </div>
  `;
}

// List events carry deferred summaries for import-sized snapshots. Fetch
// the full event by id only when a row is opened or restored, and cache it
// back into the list so repeat opens do not refetch.
async function loadFullAuditEvent(event) {
  if (!event?._id || (!event.before?.deferred && !event.after?.deferred)) return event;
  const full = await apiRequest(`/audit/${event._id}`, {
    headers: store.getAuthHeaders(),
  }, { on401: () => store.logout() });
  const index = auditEvents.indexOf(event);
  if (index !== -1) auditEvents[index] = full;
  return full;
}

async function loadAuditEvents() {
  auditLoading = true;
  auditLoaded = false;
  auditError = '';
  try {
    const data = await apiRequest('/audit?limit=50', {
      headers: store.getAuthHeaders(),
    }, { on401: () => store.logout() });
    if (!Array.isArray(data)) throw new Error('Failed to load activity');
    auditEvents = data;
  } catch (err) {
    auditError = err.message || 'Failed to load activity';
  } finally {
    auditLoading = false;
    auditLoaded = true;
    requestRender();
  }
}

export function render() {
  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'monthly', label: 'Monthly' },
    { id: 'weekly', label: 'Weekly' },
    { id: 'summary', label: 'Summary Pack' },
    { id: 'activity', label: 'Activity' },
  ];

  let tabContent = '';
  if (activeTab === 'overview') tabContent = renderOverview();
  else if (activeTab === 'monthly') tabContent = renderMonthly();
  else if (activeTab === 'weekly') tabContent = renderWeekly();
  else if (activeTab === 'summary') tabContent = renderSummaryPack();
  else if (activeTab === 'activity') tabContent = renderActivity();

  return `
    <div class="page-header">
      <div><h2>Reports</h2><p>Analytics and summaries of your OJT attendance</p></div>
    </div>
    <div class="tabs no-print">
      ${tabs.map(t => `<button class="tab ${activeTab === t.id ? 'active' : ''}" data-tab="${t.id}">${t.label}</button>`).join('')}
    </div>
    <div id="tab-content">${tabContent}</div>
  `;
}

export function mount() {
  if (activeTab === 'activity' && !auditLoaded && !auditLoading) {
    loadAuditEvents();
  }
  document.querySelectorAll('.btn-audit-view').forEach(btn => {
    btn.addEventListener('click', async () => {
      let event = auditEvents[Number(btn.dataset.index)];
      if (!event) return;
      try {
        event = await loadFullAuditEvent(event);
      } catch (err) {
        toast(err.message || 'Failed to load activity details', 'error');
        return;
      }
      openModal(renderAuditPreview(event));
      document.querySelector('.modal-close-btn')?.addEventListener('click', closeModal);
      document.querySelector('.modal-cancel-btn')?.addEventListener('click', closeModal);
      document.getElementById('audit-restore-before')?.addEventListener('click', async () => {
        try {
          await restoreAuditVersion(event, 'before');
          closeModal();
          auditLoaded = false;
          toast('Snapshot restored from activity log', 'success');
          loadAuditEvents();
        } catch (err) {
          toast(err.message || 'Failed to restore snapshot', 'error');
        }
      });
      document.getElementById('audit-restore-after')?.addEventListener('click', async () => {
        try {
          await restoreAuditVersion(event, 'after');
          closeModal();
          auditLoaded = false;
          toast('Snapshot restored from activity log', 'success');
          loadAuditEvents();
        } catch (err) {
          toast(err.message || 'Failed to restore snapshot', 'error');
        }
      });
    });
  });
  document.querySelectorAll('.btn-audit-restore').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!auditEvents[Number(btn.dataset.index)]) return;
      try {
        const event = await loadFullAuditEvent(auditEvents[Number(btn.dataset.index)]);
        await restoreAuditVersion(event, getQuickRestoreVersion(event));
        auditLoaded = false;
        toast('Snapshot restored from activity log', 'success');
        loadAuditEvents();
      } catch (err) {
        toast(err.message || 'Failed to restore snapshot', 'error');
      }
    });
  });
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      activeTab = tab.dataset.tab;
      if (activeTab === 'activity') auditLoaded = false;
      requestRender();
    });
  });
}
