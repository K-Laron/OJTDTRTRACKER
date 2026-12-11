import { User } from '../models.js';
import { createAuthToken, hashAuthToken } from './auth-token.js';
import { invalidateUserAuth } from './auth-cache.js';
import { hashPassword, isHashedPassword, verifyPassword } from './password.js';
import { ValidationError } from '../routes/errors.js';
import { writeAuditEvent } from './audit.service.js';

const USERNAME_RE = /^[a-z0-9._-]+$/;
const MIN_USERNAME_LENGTH = 3;
const MAX_USERNAME_LENGTH = 64;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 128;

export function normalizeUsername(value) {
  return String(value || '').trim().toLowerCase();
}

export function validateAuthInput({ username, password } = {}, { enforcePasswordPolicy = true } = {}) {
  const normalizedUsername = normalizeUsername(username);
  const normalizedPassword = String(password || '');

  if (!normalizedUsername || !normalizedPassword) {
    throw new ValidationError('Username and password are required');
  }
  if (normalizedUsername.length < MIN_USERNAME_LENGTH || normalizedUsername.length > MAX_USERNAME_LENGTH) {
    throw new ValidationError(`Username must be ${MIN_USERNAME_LENGTH} to ${MAX_USERNAME_LENGTH} characters`);
  }
  if (!USERNAME_RE.test(normalizedUsername)) {
    throw new ValidationError('Username can only use letters, numbers, dot, underscore, and hyphen');
  }
  // Login keeps accepting stored legacy passwords that predate the policy.
  if (normalizedPassword.length > MAX_PASSWORD_LENGTH) {
    throw new ValidationError(`Password must be ${MAX_PASSWORD_LENGTH} characters or fewer`);
  }
  if (enforcePasswordPolicy && normalizedPassword.length < MIN_PASSWORD_LENGTH) {
    throw new ValidationError(`Password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
  }

  return { username: normalizedUsername, password: normalizedPassword };
}

async function issueAuthResponse(user) {
  const authToken = createAuthToken();
  user.authTokenHash = hashAuthToken(authToken);
  user.authTokenCreatedAt = new Date();
  await user.save();
  // Rotating the token must retire any cached verification of the old one.
  invalidateUserAuth(user._id.toString());
  return {
    success: true,
    userId: user._id.toString(),
    username: user.username,
    authToken,
  };
}

// Unknown-user logins return immediately while real ones pay scrypt cost,
// which turns response time into a username oracle. Verifying against a
// dummy hash on those paths keeps the timing uniform.
let dummyHashPromise = null;
async function verifyAgainstDummy(password) {
  dummyHashPromise ??= hashPassword('dummy-password-for-timing-equalization');
  const dummyHash = await dummyHashPromise;
  await verifyPassword(password, dummyHash);
}

export async function register({ username, password }) {
  const existing = await User.findOne({ username });
  if (existing) {
    await verifyAgainstDummy(password);
    return { status: 400, body: { error: 'Username already exists' } };
  }

  const user = new User({ username, password: await hashPassword(password) });
  return { status: 200, body: await issueAuthResponse(user) };
}

export async function login({ username, password }) {
  const user = await User.findOne({ username });
  if (!user) {
    await verifyAgainstDummy(password);
    return { status: 401, body: { error: 'Invalid credentials' } };
  }

  // Plain-text legacy rows no longer authenticate here. Run
  // scripts/migrate-legacy-passwords.mjs first: it hashes the stored
  // values in place, after which the same passwords work again.
  const verified = isHashedPassword(user.password)
    && await verifyPassword(password, user.password);
  if (!verified) return { status: 401, body: { error: 'Invalid credentials' } };

  return { status: 200, body: await issueAuthResponse(user) };
}

export async function changePassword(userId, { currentPassword, newPassword } = {}) {
  const current = String(currentPassword || "");
  const next = String(newPassword || "");

  if (!current || !next) {
    throw new ValidationError("Current password and new password are required");
  }
  if (next.length < MIN_PASSWORD_LENGTH || next.length > MAX_PASSWORD_LENGTH) {
    throw new ValidationError(`Password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`);
  }

  const user = await User.findById(userId);
  if (!user) return { status: 404, body: { error: "User not found" } };

  const verified = isHashedPassword(user.password)
    && await verifyPassword(current, user.password);

  if (!verified) return { status: 401, body: { error: "Current password is incorrect" } };

  user.password = await hashPassword(next);
  // Rotating the session token here retires every other copy of the old
  // session, including any stolen one. The caller adopts the new token.
  const authToken = createAuthToken();
  user.authTokenHash = hashAuthToken(authToken);
  user.authTokenCreatedAt = new Date();
  await user.save();
  invalidateUserAuth(user._id.toString());
  try {
    await writeAuditEvent({
      userId: user._id.toString(),
      entity: 'auth',
      action: 'password_change',
      before: null,
      after: null,
    });
  } catch (err) {
    console.error('Audit write failed:', err);
  }
  return { status: 200, body: { success: true, message: "Password changed successfully", authToken } };
}

export async function logout(userId) {
  const user = await User.findById(userId).select('authTokenHash authTokenCreatedAt');
  if (!user) return { status: 404, body: { error: "User not found" } };

  user.authTokenHash = '';
  user.authTokenCreatedAt = undefined;
  await user.save();
  invalidateUserAuth(user._id.toString());
  return { status: 200, body: { success: true } };
}
