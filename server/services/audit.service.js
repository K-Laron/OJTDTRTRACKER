import mongoose from 'mongoose';
import { AuditEvent } from '../models.js';

export async function writeAuditEvent(event, session = null) {
  await AuditEvent.create([{
    ts: new Date(),
    meta: null,
    ...event,
  }], session ? { session } : undefined);
}

// Import and rollback events store a full state snapshot (every entry and
// holiday) in before/after. Sending 50 of those on every Activity list read
// costs megabytes for data nobody opens. List reads replace a state
// snapshot with counts; the full event is fetched by id only when a row is
// opened or restored. Single-document snapshots (entry/holiday/config)
// stay inline because the list already renders their date and profile.
export function summarizeSnapshot(snapshot) {
  if (!snapshot || !Array.isArray(snapshot.entries) || !Array.isArray(snapshot.holidays)) {
    return snapshot;
  }
  return {
    deferred: true,
    entriesCount: snapshot.entries.length,
    holidaysCount: snapshot.holidays.length,
    profileName: snapshot.profile?.name || '',
  };
}

export function summarizeAuditEvent(event) {
  if (!event) return event;
  return {
    ...event,
    before: summarizeSnapshot(event.before),
    after: summarizeSnapshot(event.after),
  };
}

export async function readAuditEvents(userId, limit = 50) {
  const events = await AuditEvent
    .find({ userId })
    .sort({ ts: -1, _id: -1 })
    .limit(limit)
    .lean();
  return events.map(summarizeAuditEvent);
}

export async function readAuditEvent(userId, id) {
  if (!mongoose.isObjectIdOrHexString(id)) return null;
  return AuditEvent.findOne({ _id: id, userId }).lean();
}
