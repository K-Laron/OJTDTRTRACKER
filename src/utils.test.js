import test from 'node:test';
import assert from 'node:assert/strict';

globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.document = { body: { className: '' }, dispatchEvent() {} };
globalThis.window = { location: { hash: '' }, dispatchEvent() {} };
globalThis.Event = class Event { constructor(type) { this.type = type; } };

const { fmtDate, fmtDateLong, getDayName } = await import('./utils.js');

test('date label formatting keeps output for valid, repeated, and invalid dates', () => {
  assert.equal(fmtDate('2026-12-31'), 'Dec 31, 2026');
  assert.equal(fmtDate('2026-12-31'), 'Dec 31, 2026');
  assert.equal(fmtDateLong('2026-12-31'), 'Thursday, December 31, 2026');
  assert.equal(getDayName('2026-12-31'), 'Thu');
  assert.equal(fmtDate('invalid'), 'Invalid Date');
});
