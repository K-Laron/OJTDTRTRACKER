import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildImportPreview,
  calculateCompletionForecast,
  DEFAULT_SETTINGS,
  entriesConflict,
  normalizeSettings,
  resolveEntryUpdate,
  sanitizeEntry,
  sanitizeHoliday,
  sanitizeImportPayload,
} from './tracker-core.js';

test('sanitizeEntry recalculates derived fields from raw times', () => {
  const entry = sanitizeEntry({
    id: 'entry-1',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:30',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:30',
    hoursRendered: 999,
    overtimeHours: 999,
    lateMinutes: 999,
    undertimeMinutes: 999,
  }, DEFAULT_SETTINGS);

  assert.equal(entry.hoursRendered, 8);
  assert.equal(entry.overtimeHours, 0);
  assert.equal(entry.lateMinutes, 30);
  assert.equal(entry.undertimeMinutes, 0);
});

test('sanitizeEntry merges partial updates with the existing entry', () => {
  const existing = {
    id: 'entry-2',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '',
    remarks: '',
    activities: '',
    createdAt: '2026-03-21T00:00:00.000Z',
  };

  const updated = sanitizeEntry({
    pmTimeOut: '18:00',
  }, DEFAULT_SETTINGS, { existingEntry: existing });

  assert.equal(updated.hoursRendered, 9);
  // 2026-03-21 is inside the four-day week, so the daily threshold is 10h.
  assert.equal(updated.overtimeHours, 0);
  assert.equal(updated.pmTimeIn, '13:00');
  assert.equal(updated.pmTimeOut, '18:00');
});

test('sanitizeEntry applies the pre-four-day-week overtime threshold before 2026-03-09', () => {
  const before = sanitizeEntry({
    id: 'entry-3a',
    date: '2026-03-06',
    status: 'present',
    amTimeIn: '07:30',
    amTimeOut: '11:30',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
  }, DEFAULT_SETTINGS);

  assert.equal(before.hoursRendered, 8);
  assert.equal(before.overtimeHours, 0);

  const after = sanitizeEntry({
    id: 'entry-3b',
    date: '2026-03-09',
    status: 'present',
    amTimeIn: '07:30',
    amTimeOut: '11:30',
    pmTimeIn: '13:00',
    pmTimeOut: '17:30',
  }, DEFAULT_SETTINGS);

  assert.equal(after.hoursRendered, 8.5);
  assert.equal(after.overtimeHours, 0);
});

test('sanitizeEntry measures late and undertime against the historical split schedule', () => {
  const split = sanitizeEntry({
    id: 'entry-4',
    date: '2026-02-10',
    status: 'present',
    amTimeIn: '08:00',
    pmTimeOut: '16:00',
  }, DEFAULT_SETTINGS);

  // The split expected 07:30 in, not the profile's 08:00.
  assert.equal(split.lateMinutes, 30);
  assert.equal(split.undertimeMinutes, 60);

  const onProfile = sanitizeEntry({
    id: 'entry-5',
    date: '2026-04-10',
    status: 'present',
    amTimeIn: '08:00',
    pmTimeOut: '16:00',
  }, DEFAULT_SETTINGS);

  assert.equal(onProfile.lateMinutes, 0);
  assert.equal(onProfile.undertimeMinutes, 60);
});

test('sanitizeEntry rejects overlapping or inverted AM and PM sessions', () => {
  assert.throws(() => {
    sanitizeEntry({
      id: 'inv-1',
      date: '2026-03-21',
      status: 'present',
      amTimeIn: '08:00',
      amTimeOut: '13:00',
      pmTimeIn: '12:30',
      pmTimeOut: '17:00',
    });
  }, /PM Time In cannot be before AM Time Out/);

  assert.throws(() => {
    sanitizeEntry({
      id: 'inv-2',
      date: '2026-03-21',
      status: 'present',
      amTimeIn: '13:00',
      pmTimeIn: '12:00',
    });
  }, /PM Time In must be after AM Time In/);

  assert.throws(() => {
    sanitizeEntry({
      id: 'inv-3',
      date: '2026-03-21',
      status: 'present',
      amTimeIn: '08:00',
      amTimeOut: '17:00',
      pmTimeOut: '16:00',
    });
  }, /PM Time Out must be after AM Time Out/);
});

test('sanitizeImportPayload rejects duplicate entry dates', () => {
  assert.throws(() => {
    sanitizeImportPayload({
      entries: [
        { id: 'e1', date: '2026-03-21', amTimeIn: '08:00', amTimeOut: '12:00' },
        { id: 'e2', date: '2026-03-21', amTimeIn: '13:00', amTimeOut: '17:00' },
      ],
    });
  }, /Duplicate entry date/);
});

test('sanitizeImportPayload rejects duplicate ids and duplicate holiday dates', () => {
  assert.throws(() => {
    sanitizeImportPayload({
      entries: [
        { id: 'dup', date: '2026-03-21', amTimeIn: '08:00', amTimeOut: '12:00' },
        { id: 'dup', date: '2026-03-22', amTimeIn: '08:00', amTimeOut: '12:00' },
      ],
    });
  }, /Duplicate entry id/);

  assert.throws(() => {
    sanitizeImportPayload({
      holidays: [
        { date: '2026-03-21', name: 'Holiday', type: 'holiday' },
        { date: '2026-03-21', name: 'Leave', type: 'vacation_leave' },
      ],
    });
  }, /Duplicate holiday date/);
});

test('sanitizeHoliday defaults manual source and accepts public API source', () => {
  assert.deepEqual(
    sanitizeHoliday({ date: '2026-06-12', name: 'Araw ng Kalayaan', type: 'holiday' }),
    { date: '2026-06-12', name: 'Araw ng Kalayaan', type: 'holiday', source: 'manual' }
  );

  assert.deepEqual(
    sanitizeHoliday({ date: '2026-06-12', name: 'Araw ng Kalayaan', type: 'holiday', source: 'public_api' }),
    { date: '2026-06-12', name: 'Araw ng Kalayaan', type: 'holiday', source: 'public_api' }
  );
});

test('sanitizeImportPayload recalculates imported entries using imported settings', () => {
  const payload = sanitizeImportPayload({
    settings: {
      expectedTimeIn: '09:00',
      expectedTimeOut: '18:00',
    },
    entries: [
      {
        id: 'entry-3',
        date: '2026-03-21',
        status: 'present',
        amTimeIn: '09:15',
        amTimeOut: '12:00',
        pmTimeIn: '13:00',
        pmTimeOut: '18:00',
      },
    ],
  });

  assert.equal(payload.entries[0].lateMinutes, 15);
  assert.equal(payload.entries[0].undertimeMinutes, 0);
  assert.equal(payload.settings.expectedTimeIn, '09:00');
});

test('entriesConflict only flags meaningful user-facing changes', () => {
  const current = {
    id: 'entry-4',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
    remarks: 'done',
    activities: 'coding',
    hoursRendered: 8,
  };

  assert.equal(entriesConflict(current, { ...current, hoursRendered: 99 }), false);
  assert.equal(entriesConflict(current, { ...current, remarks: 'changed' }), true);
});

test('resolveEntryUpdate auto-merges non-overlapping stale changes', () => {
  const previous = {
    id: 'entry-merge',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
    remarks: '',
    activities: 'coding',
    createdAt: '2026-03-21T00:00:00.000Z',
  };
  const current = {
    ...previous,
    remarks: 'server note',
  };

  const result = resolveEntryUpdate(current, previous, { activities: 'documentation' }, DEFAULT_SETTINGS);

  assert.equal(result.type, 'merged');
  assert.deepEqual(result.clientChangedFields, ['activities']);
  assert.deepEqual(result.serverChangedFields, ['remarks']);
  assert.equal(result.entry.remarks, 'server note');
  assert.equal(result.entry.activities, 'documentation');
});

test('resolveEntryUpdate reports overlapping stale edits as conflicts', () => {
  const previous = {
    id: 'entry-conflict',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
    remarks: '',
    activities: 'coding',
    createdAt: '2026-03-21T00:00:00.000Z',
  };
  const current = {
    ...previous,
    remarks: 'server note',
  };

  const result = resolveEntryUpdate(current, previous, { remarks: 'client note' }, DEFAULT_SETTINGS);

  assert.equal(result.type, 'conflict');
  assert.deepEqual(result.conflictingFields, ['remarks']);
});

test('buildImportPreview reports added, changed, and removed items', () => {
  const preview = buildImportPreview(
    sanitizeImportPayload({
      profile: { name: 'New Name' },
      settings: { expectedTimeIn: '09:00' },
      theme: 'light',
      entries: [
        { id: 'keep', date: '2026-03-21', status: 'present', amTimeIn: '08:30', amTimeOut: '12:00' },
        { id: 'new', date: '2026-03-22', status: 'present', amTimeIn: '08:00', amTimeOut: '12:00' },
      ],
      holidays: [
        { date: '2026-03-25', name: 'Holiday', type: 'holiday', source: 'manual' },
      ],
    }),
    {
      profile: { name: 'Old Name' },
      settings: { expectedTimeIn: '08:00' },
      theme: 'dark',
      entries: [
        { id: 'keep', date: '2026-03-21', status: 'present', amTimeIn: '08:00', amTimeOut: '12:00' },
        { id: 'remove', date: '2026-03-23', status: 'present', amTimeIn: '08:00', amTimeOut: '12:00' },
      ],
      holidays: [
        { date: '2026-03-26', name: 'Old Holiday', type: 'holiday', source: 'manual' },
      ],
    }
  );

  assert.equal(preview.diff.entriesAdded, 1);
  assert.equal(preview.diff.entriesChanged, 1);
  assert.equal(preview.diff.entriesRemoved, 1);
  assert.equal(preview.diff.holidaysAdded, 1);
  assert.equal(preview.diff.holidaysRemoved, 1);
  assert.equal(preview.diff.themeChanged, true);
  assert.deepEqual(preview.diff.changedProfileFields, ['name']);
  assert.ok(preview.diff.changedSettingFields.includes('expectedTimeIn'));
});

test('sanitizeEntry preserves present status and derived totals', () => {
  const entry = sanitizeEntry({
    id: 'entry-status-present',
    date: '2026-04-01',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
  }, DEFAULT_SETTINGS);

  assert.equal(entry.status, 'present');
  assert.equal(entry.hoursRendered, 8);
  assert.equal(entry.lateMinutes, 0);
});

test('sanitizeEntry zeroes time fields and hours for non-present statuses', () => {
  const entry = sanitizeEntry({
    id: 'entry-status-leave',
    date: '2026-04-02',
    status: 'leave',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '13:00',
    pmTimeOut: '17:00',
    remarks: 'approved leave',
  }, DEFAULT_SETTINGS);

  assert.equal(entry.status, 'leave');
  assert.equal(entry.amTimeIn, '');
  assert.equal(entry.pmTimeOut, '');
  assert.equal(entry.hoursRendered, 0);
});

test('sanitizeImportPayload preserves non-present statuses without requiring time fields', () => {
  const payload = sanitizeImportPayload({
    entries: [
      {
        id: 'entry-vacation',
        date: '2026-04-03',
        status: 'vacation',
        remarks: 'approved trip',
      },
    ],
  });

  assert.equal(payload.entries[0].status, 'vacation');
  assert.equal(payload.entries[0].hoursRendered, 0);
});

test('calculateCompletionForecast skips non-working future statuses', () => {
  const forecast = calculateCompletionForecast({
    today: '2026-04-06',
    requiredHours: 40,
    entries: [
      { date: '2026-04-01', status: 'present', hoursRendered: 8 },
      { date: '2026-04-02', status: 'present', hoursRendered: 8 },
      { date: '2026-04-03', status: 'present', hoursRendered: 8 },
      { date: '2026-04-07', status: 'leave', hoursRendered: 0 },
      { date: '2026-04-08', status: 'vacation', hoursRendered: 0 },
      { date: '2026-04-09', status: 'no_ojt', hoursRendered: 0 },
      { date: '2026-04-10', status: 'holiday', hoursRendered: 0 },
    ],
  });

  assert.equal(forecast.avgPerDay, 8);
  assert.equal(forecast.remainingHours, 16);
  assert.equal(forecast.workingDaysRemaining, 2);
  assert.equal(forecast.estimatedDate, '2026-04-14');
  assert.deepEqual(
    forecast.excludedDates.map(item => item.status),
    ['leave', 'vacation', 'no_ojt']
  );
});

test('calculateCompletionForecast skips Fridays after the four-day workweek starts on 2026-03-09', () => {
  const forecast = calculateCompletionForecast({
    today: '2026-03-12',
    requiredHours: 40,
    entries: [
      { date: '2026-03-09', status: 'present', hoursRendered: 8 },
      { date: '2026-03-10', status: 'present', hoursRendered: 8 },
      { date: '2026-03-11', status: 'present', hoursRendered: 8 },
      { date: '2026-03-12', status: 'present', hoursRendered: 8 },
    ],
  });

  assert.equal(forecast.avgPerDay, 8);
  assert.equal(forecast.remainingHours, 8);
  assert.equal(forecast.workingDaysRemaining, 1);
  assert.equal(forecast.estimatedDate, '2026-03-16');
});

test('resolveEntryUpdate applies direct updates when previousState is missing', () => {
  const current = {
    id: 'entry-direct',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '',
    pmTimeOut: '',
    remarks: '',
    activities: '',
    createdAt: '2026-03-21T00:00:00.000Z',
  };
  const result = resolveEntryUpdate(current, null, { remarks: 'hello' }, DEFAULT_SETTINGS);
  assert.equal(result.type, 'direct');
  assert.deepEqual(result.conflictingFields, []);
});

test('resolveEntryUpdate revalidates merged entries and throws on invalid time', () => {
  const previous = {
    id: 'entry-bad-merge',
    date: '2026-03-21',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
    pmTimeIn: '',
    pmTimeOut: '',
    remarks: '',
    activities: '',
    createdAt: '2026-03-21T00:00:00.000Z',
  };
  const current = { ...previous };
  assert.throws(() => {
    resolveEntryUpdate(current, { ...previous, remarks: 'x' }, { amTimeIn: 'bad' }, DEFAULT_SETTINGS);
  });
});

test('calculateCompletionForecast returns null with no present entries', () => {
  const forecast = calculateCompletionForecast({
    today: '2026-04-06',
    requiredHours: 40,
    entries: [{ date: '2026-04-01', status: 'leave', hoursRendered: 0 }],
  });
  assert.equal(forecast, null);
});

test('calculateCompletionForecast returns zero remaining when requirement is met', () => {
  const forecast = calculateCompletionForecast({
    today: '2026-04-06',
    requiredHours: 16,
    entries: [
      { date: '2026-04-01', status: 'present', hoursRendered: 8 },
      { date: '2026-04-02', status: 'present', hoursRendered: 8 },
    ],
  });
  assert.equal(forecast.remainingHours, 0);
  assert.equal(forecast.workingDaysRemaining, 0);
  assert.equal(forecast.estimatedDate, '2026-04-06');
});

test('normalizeSettings rejects invalid lastBackupDate with field error', () => {
  assert.throws(() => {
    normalizeSettings({ lastBackupDate: 'not-a-date' });
  }, /Last Backup Date is invalid/);
});

test('sanitizeEntry uses injected now for createdAt', () => {
  const entry = sanitizeEntry({
    id: 'entry-now',
    date: '2026-04-01',
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '12:00',
  }, DEFAULT_SETTINGS, { now: '2026-04-01T00:00:00.000Z' });
  assert.equal(entry.createdAt, '2026-04-01T00:00:00.000Z');
});

test('calculateCompletionForecast returns three scenarios ordered conservative to optimistic', () => {
  const longDay = (date, hours) => ({
    date,
    status: 'present',
    amTimeIn: '08:00',
    amTimeOut: '17:00',
    hoursRendered: hours,
  });
  const forecast = calculateCompletionForecast({
    today: '2026-04-06',
    requiredHours: 120,
    entries: [
      longDay('2026-03-27', 12),
      longDay('2026-03-30', 12),
      longDay('2026-03-31', 12),
      longDay('2026-04-01', 3),
      longDay('2026-04-02', 3),
      longDay('2026-04-03', 3),
    ],
  });

  const { conservative, expected, optimistic } = forecast.scenarios;
  assert.equal(forecast.lifetimeAvgPerDay, 7.5);
  assert.equal(forecast.recentAvgPerDay, 6.6);
  assert.ok(Math.abs(forecast.weightedAvgPerDay - 6.9) < 1e-9);
  assert.equal(conservative.avgPerDay, 6.6);
  assert.ok(Math.abs(expected.avgPerDay - 6.9) < 1e-9);
  assert.equal(optimistic.avgPerDay, 7.5);
  assert.ok(conservative.estimatedDate >= expected.estimatedDate);
  assert.ok(expected.estimatedDate >= optimistic.estimatedDate);
  assert.equal(forecast.estimatedDate, expected.estimatedDate);
  assert.ok(forecast.suggestions.some(suggestion => suggestion.includes('slower than your full-history average')));
});

test('calculateCompletionForecast excludes holidays supplied by the caller', () => {
  const forecast = calculateCompletionForecast({
    today: '2026-04-06',
    requiredHours: 40,
    entries: [
      { date: '2026-04-01', status: 'present', amTimeIn: '08:00', amTimeOut: '17:00', hoursRendered: 8 },
      { date: '2026-04-02', status: 'present', amTimeIn: '08:00', amTimeOut: '17:00', hoursRendered: 8 },
      { date: '2026-04-03', status: 'present', amTimeIn: '08:00', amTimeOut: '17:00', hoursRendered: 8 },
    ],
    holidays: [{ date: '2026-04-07', type: 'holiday' }],
  });

  assert.deepEqual(forecast.excludedDates, [{ date: '2026-04-07', status: 'holiday' }]);
  assert.equal(forecast.estimatedDate, '2026-04-09');
});

test('sanitizeEntry rejects overflow calendar dates', () => {
  assert.throws(() => sanitizeEntry({
    id: 'entry-feb30',
    date: '2026-02-30',
    status: 'present',
    amTimeIn: '08:00',
  }, DEFAULT_SETTINGS), /Entry date is invalid/);
});

test('sanitizeEntry ignores a client-supplied createdAt', () => {
  const entry = sanitizeEntry({
    id: 'entry-forged',
    date: '2026-04-01',
    status: 'present',
    amTimeIn: '08:00',
    createdAt: '1999-01-01T00:00:00.000Z',
  }, DEFAULT_SETTINGS, { now: '2026-04-01T00:00:00.000Z' });
  assert.equal(entry.createdAt, '2026-04-01T00:00:00.000Z');
});

test('sanitizeEntry rejects overlong free text', () => {
  assert.throws(() => sanitizeEntry({
    id: 'entry-long',
    date: '2026-04-01',
    status: 'present',
    amTimeIn: '08:00',
    activities: 'x'.repeat(10001),
  }, DEFAULT_SETTINGS), /Activities must be 10000 characters or fewer/);
});
