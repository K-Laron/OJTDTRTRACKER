import test from 'node:test';
import assert from 'node:assert/strict';
import { readAuditEvent, summarizeAuditEvent, summarizeSnapshot } from './audit.service.js';

const stateSnapshot = {
  entries: [{ id: 'a' }, { id: 'b' }],
  holidays: [{ date: '2026-01-01' }],
  profile: { name: 'Kenneth' },
  settings: {},
  theme: 'dark',
};

test('state snapshots are deferred to counts in list summaries', () => {
  assert.deepEqual(summarizeSnapshot(stateSnapshot), {
    deferred: true,
    entriesCount: 2,
    holidaysCount: 1,
    profileName: 'Kenneth',
  });
});

test('single-document snapshots pass through unchanged', () => {
  const entry = { id: 'a', date: '2026-02-04', hoursRendered: 8 };
  assert.equal(summarizeSnapshot(entry), entry);
  assert.equal(summarizeSnapshot(null), null);
  assert.equal(summarizeSnapshot(undefined), undefined);

  const config = { profile: { name: 'Kenneth' }, settings: {}, theme: 'dark' };
  assert.equal(summarizeSnapshot(config), config);
});

test('summarizeAuditEvent defers both sides and keeps metadata', () => {
  const event = {
    _id: 'evt1',
    entity: 'import',
    action: 'replace',
    ts: '2026-02-04T00:00:00.000Z',
    before: stateSnapshot,
    after: { ...stateSnapshot, entries: [] },
    meta: { transactional: true },
  };
  const summary = summarizeAuditEvent(event);
  assert.equal(summary._id, 'evt1');
  assert.equal(summary.entity, 'import');
  assert.deepEqual(summary.after, {
    deferred: true,
    entriesCount: 0,
    holidaysCount: 1,
    profileName: 'Kenneth',
  });
  assert.equal(summary.before.deferred, true);
  assert.deepEqual(summary.meta, { transactional: true });
});

test('readAuditEvent rejects malformed ids without querying', async () => {
  assert.equal(await readAuditEvent('user-1', 'not-an-object-id'), null);
});
