import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { body: { className: '' }, dispatchEvent() {} };
globalThis.window = { location: { hash: '' }, dispatchEvent() {} };
globalThis.Event = class Event { constructor(type) { this.type = type; } };

const { store } = await import('./store.js');

const worked = (id, date, hoursRendered = 8) => ({
  id,
  date,
  status: 'present',
  amTimeIn: '08:00',
  amTimeOut: '12:00',
  pmTimeIn: '13:00',
  pmTimeOut: '17:00',
  hoursRendered,
  overtimeHours: 0,
  lateMinutes: 0,
  undertimeMinutes: 0,
  createdAt: '2026-02-04T08:00:00.000Z',
});

function seed() {
  store.state.entries = [worked('a', '2026-02-04'), worked('b', '2026-02-05')];
  store.state.holidays = [{ date: '2026-02-06', name: 'Holiday', type: 'holiday' }];
  store._markResourcesChanged(['entries', 'holidays', 'config']);
}

test('an identical delta does not bump versions or notify', () => {
  seed();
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

test('a changed delta applies once and replaces by date', () => {
  seed();
  let notifications = 0;
  const unsubscribe = store.subscribe(() => { notifications += 1; });
  try {
    store._applyDelta({
      entries: [
        worked('a2', '2026-02-04', 7.5),
        worked('c', '2026-02-07'),
      ],
    });
    assert.equal(notifications, 1);
    assert.equal(store.state.entries.length, 3);
    assert.equal(store.getEntryByDate('2026-02-04').id, 'a2');
    assert.equal(store.getEntryByDate('2026-02-04').hoursRendered, 7.5);
    assert.equal(store.getEntry('a'), null, 'the replaced row id is gone');
  } finally {
    unsubscribe();
  }
});

test('deletes in the same delta remove entries and holidays', () => {
  seed();
  store._applyDelta({
    deletedEntries: ['b'],
    deletedHolidays: ['2026-02-06'],
  });
  assert.equal(store.state.entries.length, 1);
  assert.equal(store.state.holidays.length, 0);
});

test('a config delta matching current state is a no-op', () => {
  seed();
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
