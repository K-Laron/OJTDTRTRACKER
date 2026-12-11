import { Entry } from '../models.js';
import {
  entriesConflict,
  resolveEntryUpdate,
  sanitizeEntry,
} from '../tracker-core.js';
import { getUserSettings } from './config.service.js';
import { notifyClients } from '../sync-hub.js';
import { writeAuditEvent } from './audit.service.js';
import { cleanEntryForAudit } from './snapshots.js';
import { ValidationError } from '../routes/errors.js';

// Single-document writes do not need a transaction. Audit inserts are
// dispatched without awaiting: the audit trail is observability, not part
// of the mutation's correctness, and must not add a round trip to every
// mutation response.
function auditQuietly(event) {
  writeAuditEvent(event).catch(err => {
    console.error('Audit write failed:', err);
  });
}

function toConflictResponse(current, resolution) {
  return {
    error: 'Entry changed elsewhere',
    current,
    conflicts: resolution.conflictingFields,
    clientChangedFields: resolution.clientChangedFields,
    serverChangedFields: resolution.serverChangedFields,
  };
}

export async function listEntries(userId, { dateFrom = '', dateTo = '', page, limit } = {}) {
  const query = { userId };
  if (dateFrom || dateTo) {
    query.date = {};
    if (dateFrom) query.date.$gte = dateFrom;
    if (dateTo) query.date.$lte = dateTo;
  }

  const entryQuery = Entry.find(query).sort({ date: -1 }).lean();
  if (Number.isFinite(page) || Number.isFinite(limit)) {
    const safePage = Math.max(1, Number.isFinite(page) ? page : 1);
    const safeLimit = Math.min(500, Math.max(1, Number.isFinite(limit) ? limit : 50));
    const [items, total] = await Promise.all([
      entryQuery.skip((safePage - 1) * safeLimit).limit(safeLimit),
      Entry.countDocuments(query),
    ]);
    return {
      items,
      page: safePage,
      limit: safeLimit,
      total,
      hasMore: safePage * safeLimit < total,
    };
  }

  return entryQuery;
}

export async function createEntry(userId, body) {
  // Settings and the duplicate-date check are independent; run them together.
  // sanitizeEntry may normalize the date, in which case the check is redone.
  const rawDate = typeof body?.date === 'string' ? body.date : '';
  const [settings, existingOnRawDate] = await Promise.all([
    getUserSettings(userId),
    rawDate ? Entry.findOne({ userId, date: rawDate }).lean() : Promise.resolve(null),
  ]);
  const sanitizedEntry = sanitizeEntry(body, settings, { requireId: true });

  let existing = existingOnRawDate;
  if (sanitizedEntry.date !== rawDate) {
    existing = await Entry.findOne({ userId, date: sanitizedEntry.date }).lean();
  }
  if (existing) {
    throw new ValidationError('An entry for this date already exists');
  }

  const [createdEntry] = await Entry.create([{ ...sanitizedEntry, userId }]);
  auditQuietly({
    userId,
    entity: 'entry',
    action: 'create',
    after: cleanEntryForAudit(createdEntry.toObject()),
  });
  notifyClients(userId, ['entries'], { entries: [createdEntry.toObject()] });
  return createdEntry;
}

export async function updateEntry(userId, id, body = {}) {
  const { previousState, ...updates } = body;
  // Lean read + updateOne: resolution.entry is already validated and
  // recalculated by the tracker core, so hydrating a Mongoose document
  // just to save it back is wasted work on the hot path.
  const [current, settings] = await Promise.all([
    Entry.findOne({ id, userId }).lean(),
    getUserSettings(userId),
  ]);
  if (!current) return { status: 404, body: { error: 'Entry not found' } };

  const resolution = resolveEntryUpdate(current, previousState, updates, settings);
  if (resolution.type === 'conflict') {
    return {
      status: 409,
      body: toConflictResponse(current, resolution),
    };
  }

  if (resolution.entry.date !== current.date) {
    const duplicateDateEntry = await Entry.findOne({ userId, date: resolution.entry.date, id: { $ne: id } }).lean();
    if (duplicateDateEntry) {
      throw new ValidationError('An entry for this date already exists');
    }
  }

  await Entry.updateOne({ _id: current._id }, { $set: resolution.entry });
  const updatedEntry = { ...current, ...resolution.entry };
  auditQuietly({
    userId,
    entity: 'entry',
    action: resolution.type === 'merged' ? 'merge' : 'update',
    before: cleanEntryForAudit(previousState || {}),
    after: cleanEntryForAudit(updatedEntry),
    meta: resolution.type === 'merged'
      ? {
          mergedFields: resolution.clientChangedFields,
          serverChangedFields: resolution.serverChangedFields,
        }
      : null,
  });

  notifyClients(userId, ['entries'], { entries: [updatedEntry] });
  return { status: 200, body: updatedEntry };
}

export async function deleteEntry(userId, id, body = {}) {
  const previousState = body?.previousState;
  const force = body?.force === true;
  const currentObject = await Entry.findOne({ id, userId }).lean();
  if (!currentObject) return { status: 404, body: { error: 'Entry not found' } };

  const conflicted = entriesConflict(currentObject, previousState);
  if (conflicted && !force) {
    return {
      status: 409,
      body: {
        error: 'Entry changed elsewhere',
        current: currentObject,
        conflicts: ['delete'],
      },
    };
  }

  await Entry.deleteOne({ _id: currentObject._id });
  // Destructive actions wait for their audit record. A lost delete entry
  // is exactly the record needed to reconstruct what happened.
  try {
    await writeAuditEvent({
      userId,
      entity: 'entry',
      action: force && conflicted ? 'force-delete' : 'delete',
      before: cleanEntryForAudit(currentObject),
    });
  } catch (err) {
    console.error('Audit write failed:', err);
  }
  notifyClients(userId, ['entries'], { deletedEntries: [id] });
  return { status: 200, body: { success: true } };
}
