import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VersionedMemo,
  buildEntryIndex,
  buildHolidayIndex,
  normalizeHolidayYears,
  yearsInHolidays,
} from './store-derived.js';

test('VersionedMemo recomputes only when a dependency version changes', () => {
  const versions = { entries: 0, holidays: 0 };
  const memo = new VersionedMemo(resource => versions[resource]);
  let computes = 0;
  const read = () => memo.get('status', '2026:2', ['entries', 'holidays'], () => ++computes);

  assert.equal(read(), 1);
  assert.equal(read(), 1, 'unchanged versions return the cached value');
  versions.holidays += 1;
  assert.equal(read(), 2, 'a dependency bump recomputes');
  assert.equal(read(), 2);
});

test('VersionedMemo keys distinct params separately', () => {
  const memo = new VersionedMemo(() => 0);
  assert.equal(memo.get('forecast', '2026-04-06', ['entries'], () => 'a'), 'a');
  assert.equal(memo.get('forecast', '2026-04-07', ['entries'], () => 'b'), 'b');
  assert.equal(memo.get('forecast', '2026-04-06', ['entries'], () => 'c'), 'a');
});

test('buildEntryIndex buckets months ascending and indexes by date and id', () => {
  const entries = [
    { id: 'c', date: '2026-03-02' },
    { id: 'a', date: '2026-02-04' },
    { id: 'b', date: '2026-02-10' },
  ];
  const index = buildEntryIndex(entries);

  assert.deepEqual(index.byMonth.get('2026-02').map(e => e.id), ['a', 'b']);
  assert.deepEqual(index.sortedDesc.map(e => e.id), ['c', 'b', 'a']);
  assert.equal(index.byDate.get('2026-03-02').id, 'c');
  assert.equal(index.byId.get('a').date, '2026-02-04');
  assert.equal(index.byMonth.get('2026-04'), undefined);
});

test('buildHolidayIndex buckets months ascending', () => {
  const index = buildHolidayIndex([
    { date: '2026-04-07', name: 'B' },
    { date: '2026-04-01', name: 'A' },
  ]);
  assert.deepEqual(index.byMonth.get('2026-04').map(h => h.name), ['A', 'B']);
  assert.equal(index.byDate.get('2026-04-07').name, 'B');
});

test('normalizeHolidayYears dedupes, sorts, and drops out-of-range years', () => {
  assert.deepEqual(normalizeHolidayYears(['2027', 2026, 2026, 'x', 1800, '2026.5']), [2026, 2027]);
  assert.deepEqual(normalizeHolidayYears(null), []);
});

test('yearsInHolidays collects the years present in a holiday list', () => {
  const years = yearsInHolidays([
    { date: '2026-01-01' },
    { date: '2027-06-01' },
    { date: '2026-12-25' },
    {},
  ]);
  assert.deepEqual([...years].sort(), [2026, 2027]);
  assert.deepEqual([...yearsInHolidays(null)], []);
});
