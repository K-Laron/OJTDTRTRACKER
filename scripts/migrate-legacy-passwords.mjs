import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { User } from '../server/models.js';
import { hashPassword, isHashedPassword } from '../server/services/password.js';

// The server no longer authenticates plain-text legacy password rows.
// This script hashes the stored value in place, so existing passwords
// keep working after migration. Dry run by default; pass --apply to write.
dotenv.config({ path: path.resolve('server/.env') });

const apply = process.argv.includes('--apply');
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/ojt_dtr_tracker';

async function main() {
  await mongoose.connect(MONGODB_URI);
  const users = await User.find({}).select('username password').lean();
  const legacy = users.filter(user => !isHashedPassword(user.password));

  console.log(`Scanned users: ${users.length}`);
  console.log(`Legacy plain-text passwords: ${legacy.length}`);
  for (const user of legacy) {
    console.log(`  ${user.username}`);
  }

  if (!apply) {
    console.log('Dry run only. Re-run with --apply to hash these passwords.');
    return;
  }
  if (!legacy.length) {
    console.log('Nothing to migrate.');
    return;
  }

  for (const user of legacy) {
    // Sequential: scrypt is deliberately expensive, and account counts
    // here are small.
    const doc = await User.findById(user._id);
    doc.password = await hashPassword(String(user.password));
    // A password that sat in plain text should not keep live sessions.
    doc.authTokenHash = '';
    doc.authTokenCreatedAt = undefined;
    await doc.save();
  }
  console.log(`Migrated: ${legacy.length}`);
}

main()
  .catch(err => {
    console.error('Legacy password migration failed:', err.message || err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
