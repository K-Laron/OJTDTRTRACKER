import test from 'node:test';
import assert from 'node:assert/strict';
import { runOptimistic, entryConflictError } from './store-mutations.js';

function fakeStore() {
  return {
    commits: [],
    skips: 0,
    _commit(resources) { this.commits.push([...resources]); },
    _queueLocalSyncSkip() { this.skips += 1; },
    _consumeLocalSyncSkip() { this.skips -= 1; },
  };
}

test('runOptimistic commits apply, queues a skip, then reconciles', async () => {
  const store = fakeStore();
  const seenSkipsDuringRequest = [];
  const result = await runOptimistic(store, ['entries'], {
    apply: () => {},
    request: async () => {
      seenSkipsDuringRequest.push(store.skips);
      return { id: 'saved' };
    },
    reconcile: () => {},
  });

  assert.deepEqual(result, { id: 'saved' });
  assert.deepEqual(seenSkipsDuringRequest, [1]);
  assert.deepEqual(store.commits, [['entries'], ['entries']]);
  assert.equal(store.skips, 1, 'the skip stays queued for the sync echo on success');
});

test('runOptimistic rolls back and hands the skip back on failure', async () => {
  const store = fakeStore();
  let rolledBack = false;
  await assert.rejects(
    runOptimistic(store, ['entries'], {
      apply: () => {},
      rollback: () => { rolledBack = true; },
      request: async () => { throw new Error('offline'); },
    }),
    /offline/,
  );

  assert.equal(rolledBack, true);
  assert.equal(store.skips, 0);
  assert.deepEqual(store.commits, [['entries'], ['entries']]);
});

test('runOptimistic suppresses commits when apply and rollback change nothing', async () => {
  const store = fakeStore();
  await assert.rejects(
    runOptimistic(store, ['entries'], {
      apply: () => false,
      rollback: () => false,
      request: async () => { throw new Error('missing'); },
    }),
    /missing/,
  );

  assert.deepEqual(store.commits, []);
  assert.equal(store.skips, 0);
});

test('runOptimistic recover installs the server copy and throws its error', async () => {
  const store = fakeStore();
  let rolledBack = false;
  const conflict = new Error('Entry changed elsewhere. Latest data was loaded.');
  await assert.rejects(
    runOptimistic(store, ['entries'], {
      apply: () => {},
      rollback: () => { rolledBack = true; },
      request: async () => { throw Object.assign(new Error('conflict'), { status: 409 }); },
      recover: err => (err.status === 409 ? conflict : null),
    }),
    err => err === conflict,
  );

  assert.equal(rolledBack, false, 'recover replaces rollback on the conflict path');
  assert.equal(store.skips, 0);
  assert.deepEqual(store.commits, [['entries'], ['entries']]);
});

test('entryConflictError carries conflict fields and opt-in changed-field lists', () => {
  const err = Object.assign(new Error('conflict'), {
    data: {
      current: { id: 'e1' },
      conflicts: ['status'],
      clientChangedFields: ['status'],
      serverChangedFields: ['remarks'],
    },
  });

  const plain = entryConflictError(err);
  assert.equal(plain.message, 'Entry changed elsewhere. Latest data was loaded.');
  assert.deepEqual(plain.current, { id: 'e1' });
  assert.equal(plain.clientChangedFields, undefined);

  const detailed = entryConflictError(err, { includeChangedFields: true });
  assert.deepEqual(detailed.clientChangedFields, ['status']);
  assert.deepEqual(detailed.serverChangedFields, ['remarks']);
});
