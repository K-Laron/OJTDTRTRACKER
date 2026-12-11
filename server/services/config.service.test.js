import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfigUpdate, sanitizeSignOffs } from './config.service.js';

test('buildConfigUpdate ignores operator keys and foreign userId', () => {
  const update = buildConfigUpdate({
    userId: 'victim-id',
    $set: { userId: 'victim-id', authTokenHash: 'pwned' },
    _id: 'someone-elses-config',
    profile: { name: 'Ada', userId: 'victim-id', $where: 'sleep(1)' },
    theme: 'light',
  });

  assert.deepEqual(Object.keys(update).sort(), ['profile', 'theme']);
  assert.equal(update.profile.name, 'Ada');
  assert.equal(update.profile.userId, undefined);
  assert.equal('userId' in update, false);
  assert.equal('$set' in update, false);
});

test('buildConfigUpdate normalizes settings and rejects invalid times', () => {
  const update = buildConfigUpdate({ settings: { requiredHours: '486', weeklyTarget: 9999 } });
  assert.equal(update.settings.requiredHours, 486);
  assert.equal(update.settings.weeklyTarget, 168);

  assert.throws(
    () => buildConfigUpdate({ settings: { expectedTimeIn: '99:99' } }),
    /Expected Time In must be a valid HH:MM time/,
  );
});

test('buildConfigUpdate only includes present sections', () => {
  assert.deepEqual(buildConfigUpdate({ theme: 'dark' }), { theme: 'dark' });
  assert.deepEqual(buildConfigUpdate({}), {});
});

test('sanitizeSignOffs keeps only month keys with known fields', () => {
  const clean = sanitizeSignOffs({
    '2026-12': {
      supervisor: '  Dr. Reyes  ',
      remarks: 'Approved',
      signedAt: '2026-12-01T00:00:00.000Z',
      evil: '<script>alert(1)</script>',
      userId: 'victim',
    },
    'not-a-month': { supervisor: 'Nobody' },
    '2026-13': null,
  });

  assert.deepEqual(Object.keys(clean), ['2026-12']);
  assert.equal(clean['2026-12'].supervisor, 'Dr. Reyes');
  assert.equal(clean['2026-12'].signedAt, '2026-12-01T00:00:00.000Z');
  assert.equal('evil' in clean['2026-12'], false);
  assert.equal('userId' in clean['2026-12'], false);
});
