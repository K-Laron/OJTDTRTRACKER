// The single seam for optimistic writes. Every mutation follows the same
// contract: apply the change locally and notify, send the request while
// skipping the echo of our own sync event, then reconcile with the server
// document on success. On failure the skip is handed back, an optional
// recover hook may install the server copy (the 409 path) and supply the
// error to throw, and otherwise rollback restores the prior state.
//
// apply and rollback return false when they changed nothing, which
// suppresses the matching commit. reconcile always commits, matching the
// former per-method code that re-notified after reconciliation.

export async function runOptimistic(store, resources, {
  apply,
  rollback,
  request,
  reconcile,
  recover,
}) {
  if (apply() !== false) store._commit(resources);
  store._queueLocalSyncSkip();

  let result;
  try {
    result = await request();
  } catch (err) {
    store._consumeLocalSyncSkip();
    if (recover) {
      const replacement = recover(err);
      if (replacement) {
        store._commit(resources);
        throw replacement;
      }
    }
    if (rollback && rollback() !== false) store._commit(resources);
    throw err;
  }

  if (reconcile) {
    reconcile(result);
    store._commit(resources);
  }
  return result;
}

// Builds the enriched error thrown when the server reports that the entry
// changed elsewhere. updateEntry also carries the changed-field lists;
// deleteEntry historically does not, so they stay opt-in.
export function entryConflictError(err, { includeChangedFields = false } = {}) {
  const conflictError = new Error('Entry changed elsewhere. Latest data was loaded.');
  conflictError.current = err.data.current;
  conflictError.conflicts = err.data.conflicts || [];
  if (includeChangedFields) {
    conflictError.clientChangedFields = err.data.clientChangedFields || [];
    conflictError.serverChangedFields = err.data.serverChangedFields || [];
  }
  return conflictError;
}
