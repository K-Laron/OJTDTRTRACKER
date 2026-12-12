// Derived reads in the store are pure functions of the entries, holidays,
// and config resources. VersionedMemo is the single caching seam for them:
// a caller names the resources a value depends on, the memo stamps the
// value with those resources' version counters, and a version bump makes
// the stamp mismatch so the next read recomputes. This replaces the former
// hand-maintained cache fields, each with its own version variable and an
// eager invalidation pass in _markResourcesChanged.

export class VersionedMemo {
  constructor(versionOf) {
    this.versionOf = versionOf;
    this.slots = new Map();
  }

  get(slot, key, deps, compute) {
    const stamp = deps.map(resource => this.versionOf(resource)).join(':');
    const cacheKey = `${slot}|${key}`;
    const hit = this.slots.get(cacheKey);
    if (hit && hit.stamp === stamp) return hit.value;
    const value = compute();
    this.slots.set(cacheKey, { stamp, value });
    return value;
  }

  clear() {
    this.slots.clear();
  }
}

export function normalizeHolidayYears(years = []) {
  return [...new Set((Array.isArray(years) ? years : [])
    .map(year => Number.parseInt(year, 10))
    .filter(year => Number.isInteger(year) && year >= 1900 && year <= 2100))]
    .sort((a, b) => a - b);
}

export function yearsInHolidays(holidays = []) {
  return new Set((Array.isArray(holidays) ? holidays : [])
    .map(holiday => Number.parseInt(String(holiday?.date || '').slice(0, 4), 10))
    .filter(year => Number.isInteger(year)));
}

// One sort + one bucket pass per entries version, instead of every reader
// filtering or sorting the full list on its own. byMonth buckets come out
// in ascending date order because they are filled from the sorted list.
export function buildEntryIndex(entries) {
  const byDate = new Map();
  const byId = new Map();
  for (const entry of entries) {
    if (entry?.date) byDate.set(entry.date, entry);
    if (entry?.id) byId.set(entry.id, entry);
  }

  const sortedAsc = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map();
  for (const entry of sortedAsc) {
    const key = entry.date.slice(0, 7);
    const bucket = byMonth.get(key);
    if (bucket) bucket.push(entry);
    else byMonth.set(key, [entry]);
  }

  return { byDate, byId, byMonth, sortedAsc, sortedDesc: [...sortedAsc].reverse() };
}

export function buildHolidayIndex(holidays) {
  const byDate = new Map(holidays.map(holiday => [holiday.date, holiday]));

  const sortedAsc = [...holidays].sort((a, b) => a.date.localeCompare(b.date));
  const byMonth = new Map();
  for (const holiday of sortedAsc) {
    const key = holiday.date.slice(0, 7);
    const bucket = byMonth.get(key);
    if (bucket) bucket.push(holiday);
    else byMonth.set(key, [holiday]);
  }

  return { byDate, byMonth, sortedAsc };
}
