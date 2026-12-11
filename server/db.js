import mongoose from 'mongoose';

export function connectDb(uri) {
  return mongoose.connect(uri);
}

export function isTransactionUnsupported(err) {
  if (!err) return false;
  return (
    err.code === 20
    || err.codeName === 'IllegalOperation'
    || /Transaction numbers are only allowed/i.test(err.message || '')
    || /replica set member or mongos/i.test(err.message || '')
  );
}

// Transaction support is detected once. Probing per call meant every
// mutation on standalone MongoDB paid a failed transaction attempt plus a
// full re-run of the work without a session.
// ponytail: single global session helper, per-route sessions if contention shows up
let transactionSupport = null;

export async function withOptionalTransaction(work) {
  if (transactionSupport === false) {
    return { result: await work(null), usedTransaction: false };
  }
  const session = await mongoose.startSession();
  try {
    let result;
    try {
      await session.withTransaction(async () => {
        result = await work(session);
      });
      transactionSupport = true;
      return { result, usedTransaction: true };
    } catch (err) {
      if (!isTransactionUnsupported(err)) throw err;
      transactionSupport = false;
      result = await work(null);
      return { result, usedTransaction: false };
    }
  } finally {
    await session.endSession();
  }
}
