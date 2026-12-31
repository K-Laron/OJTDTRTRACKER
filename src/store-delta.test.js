import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { body: { className: '' }, dispatchEvent() {} };
globalThis.window = { location: { hash: '' }, dispatchEvent() {} };
globalThis.Event = class Event { constructor(type) { this.type = type; } };

const { store } = await import('./store.js');
const { handleSyncMessage } = await import('./lib/store-realtime.js');

const worked = (id, date, remarks = '') => ({
  id,
  date,
  status: 'present',
  amTimeIn: '08:00',
  amTimeOut: '12:00',
  pmTimeIn: '13:00',
  pmTimeOut: '17:00',
  hoursRendered: 8,
  overtimeHours: 0,
  lateMinutes: 0,
  undertimeMinutes: 0,
  remarks,
  createdAt: `${date}T08:00:00.000Z`,
});

function reset(entries = [], holidays = []) {
  store.listeners = [];
  store.undoStack = [];
  store._applyServerState(entries, holidays, null, ['entries', 'holidays']);
}

test('an identical delta does not bump versions or notify', () => {
  reset(
    [worked('a', '2026-02-04'), worked('b', '2026-02-05')],
    [{ date: '2026-02-06', name: 'Holiday', type: 'holiday' }],
  );
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  try {
    const dataVersion = store.dataVersion;
    store._applyDelta({
      entries: [worked('a', '2026-02-04')],
      holidays: [{ date: '2026-02-06', name: 'Holiday', type: 'holiday' }],
    });
    assert.equal(store.dataVersion, dataVersion);
    assert.equal(notifications, 0);
  } finally {
    unsubscribe();
  }
});

test('a config delta matching current state is a no-op', () => {
  reset();
  store.state.profile = { ...store.state.profile, name: 'Kenneth' };
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  try {
    const dataVersion = store.dataVersion;
    store._applyDelta({
      config: {
        profile: { ...store.state.profile },
        settings: { ...store.state.settings },
        theme: store.state.theme,
        signOffs: { ...store.state.signOffs },
      },
    });
    assert.equal(store.dataVersion, dataVersion);
    assert.equal(notifications, 0);
  } finally {
    unsubscribe();
  }
});

test('deletes in the same delta remove entries and holidays', () => {
  reset(
    [worked('a', '2026-02-04'), worked('b', '2026-02-05')],
    [{ date: '2026-02-06', name: 'Holiday', type: 'holiday' }],
  );
  store._applyDelta({
    deletedEntries: ['b'],
    deletedHolidays: ['2026-02-06'],
  });
  assert.equal(store.state.entries.length, 1);
  assert.equal(store.state.holidays.length, 0);
});

test('sync messages within the coalesce window apply as one delta', async () => {
  reset();
  store.userId = 'user-1';
  store.authToken = 'token';
  store.isHydrating = false;
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  try {
    handleSyncMessage(store, {
      type: 'update',
      changes: { entries: [worked('a', '2026-02-04', 'one')] },
    });
    handleSyncMessage(store, {
      type: 'update',
      changes: { entries: [worked('b', '2026-02-05', 'two')] },
    });
    assert.equal(store.state.entries.length, 0, 'not applied synchronously');
    await new Promise(resolve => setTimeout(resolve, 80));
    assert.equal(notifications, 1);
    assert.equal(store.state.entries.length, 2);
  } finally {
    unsubscribe();
    store.userId = null;
    store.authToken = null;
    store._pendingDelta = null;
    if (store._deltaTimer) {
      clearTimeout(store._deltaTimer);
      store._deltaTimer = null;
    }
  }
});

test('_applyDelta applies batched entries and holidays without a refetch', () => {
  reset(
    [worked('a', '2026-02-04'), worked('b', '2026-02-05')],
    [{ date: '2026-04-01', name: 'Old', type: 'holiday', source: 'manual' }],
  );

  store._applyDelta({
    entries: [worked('a2', '2026-02-04', 'from other tab'), worked('c', '2026-02-06')],
    holidays: [
      { date: '2026-04-01', name: 'Renamed', type: 'holiday', source: 'manual' },
      { date: '2027-01-01', name: 'New Year', type: 'holiday', source: 'public_api' },
    ],
  });

  assert.equal(store.state.entries.length, 3);
  assert.equal(store.getEntryByDate('2026-02-04').id, 'a2');
  assert.equal(store.getEntriesByMonth(2026, 1).length, 3);
  assert.equal(store.state.holidays.length, 2);
  assert.equal(store.state.holidays[0].name, 'Renamed', 'existing holiday keeps its position');
  assert.equal(store.isHoliday('2027-01-01').name, 'New Year');
  assert.deepEqual([...store.syncedHolidayYears].sort(), [2026, 2027]);
});

test('failed updateEntry rolls back the optimistic patch', async () => {
  reset([worked('a', '2026-02-04', 'original')]);
  store._request = async () => { throw new Error('offline'); };

  await assert.rejects(store.updateEntry('a', { remarks: 'unsaved' }), /offline/);

  assert.equal(store.getEntryByDate('2026-02-04').remarks, 'original');
  assert.equal(store.pendingLocalSyncSkips, 0);
});

test('conflicted updateEntry installs the server copy and throws the conflict', async () => {
  reset([worked('a', '2026-02-04', 'original')]);
  const serverCopy = worked('a', '2026-02-04', 'server edit');
  store._request = async () => {
    const err = new Error('conflict');
    err.status = 409;
    err.data = { current: serverCopy, conflicts: ['remarks'], clientChangedFields: ['remarks'], serverChangedFields: ['remarks'] };
    throw err;
  };

  await assert.rejects(
    store.updateEntry('a', { remarks: 'mine' }),
    err => err.current?.remarks === 'server edit' && err.conflicts.length === 1,
  );

  assert.equal(store.getEntryByDate('2026-02-04').remarks, 'server edit');
  assert.equal(store.pendingLocalSyncSkips, 0);
});
