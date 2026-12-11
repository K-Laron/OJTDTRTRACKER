import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import mongoose from 'mongoose';
import { User } from '../server/models.js';
import { hashPassword } from '../server/services/password.js';
import { normalizeUsername } from '../server/services/auth.service.js';

// Operator recovery path for locked-out accounts. The app has no email,
// so there is no self-service reset flow. Usage:
//   node scripts/reset-password.mjs <username> --password=<new-password>
// Prefer the --password= form or NEW_PASSWORD env var over a bare
// argument so the value does not linger in shell history as an argument.
dotenv.config({ path: path.resolve('server/.env') });

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/ojt_dtr_tracker';
const positional = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const passwordArg = process.argv.find(arg => arg.startsWith('--password='));
const username = normalizeUsername(positional[0] || '');
const newPassword = passwordArg
  ? passwordArg.slice('--password='.length)
  : (process.env.NEW_PASSWORD || positional[1] || '');

async function main() {
  if (!username || !newPassword) {
    console.error('Usage: node scripts/reset-password.mjs <username> --password=<new-password>');
    process.exitCode = 1;
    return;
  }
  if (newPassword.length < 8 || newPassword.length > 128) {
    console.error('Password must be 8 to 128 characters.');
    process.exitCode = 1;
    return;
  }

  await mongoose.connect(MONGODB_URI);
  const user = await User.findOne({ username });
  if (!user) {
    console.error(`No such user: ${username}`);
    process.exitCode = 1;
    return;
  }

  user.password = await hashPassword(newPassword);
  // Retire any live session along with the old password.
  user.authTokenHash = '';
  user.authTokenCreatedAt = undefined;
  await user.save();
  console.log(`Password reset for ${username}. Previous sessions are signed out.`);
}

main()
  .catch(err => {
    console.error('Password reset failed:', err.message || err);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
