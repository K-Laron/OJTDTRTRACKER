import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
  username: { type: String, required: true, unique: true },
  // Always a scrypt hash. Any legacy plain-text rows must be hashed with
  // scripts/migrate-legacy-passwords.mjs before those users can sign in.
  password: { type: String, required: true },
  // Sessions carry a bearer token; only its sha256 is stored so a database
  // read cannot replay a live session.
  authTokenHash: { type: String, default: '' },
  authTokenCreatedAt: Date,
  createdAt: { type: Date, default: Date.now }
});

const entrySchema = new mongoose.Schema({
  userId: { type: String, required: true },
  id: { type: String, required: true },
  date: { type: String, required: true },
  status: {
    type: String,
    enum: ['present', 'leave', 'vacation', 'holiday', 'no_ojt', 'absent'],
    default: 'present',
  },
  amTimeIn: String,
  amTimeOut: String,
  pmTimeIn: String,
  pmTimeOut: String,
  hoursRendered: Number,
  overtimeHours: Number,
  lateMinutes: Number,
  undertimeMinutes: Number,
  remarks: String,
  activities: String,
  verified: { type: Boolean, default: false },
  verifiedBy: { type: String, default: "" },
  verifiedAt: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now }
});

const holidaySchema = new mongoose.Schema({
  userId: { type: String, required: true },
  date: { type: String, required: true },
  name: String,
  type: { type: String, enum: ['holiday', 'sick_leave', 'vacation_leave'] },
  source: { type: String, enum: ['manual', 'public_api'], default: 'manual' }
});

const configSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  key: { type: String, default: 'main' },
  profile: {
    name: String,
    department: String,
    school: String,
    supervisor: String,
    position: String,
    startDate: String
  },
  settings: {
    requiredHours: Number,
    breakDuration: Number,
    expectedTimeIn: String,
    expectedTimeOut: String,
    weeklyTarget: Number,
    autoBackup: String,
    lastBackupDate: Date,
    notificationsEnabled: Boolean,
    clockInReminder: String,
    clockOutReminder: String,
    timeFormat: String
  },
  theme: String,
  signOffs: { type: mongoose.Schema.Types.Mixed, default: {} }
});

const auditEventSchema = new mongoose.Schema({
  userId: { type: String, required: true, index: true },
  entity: { type: String, required: true },
  action: { type: String, required: true },
  before: { type: mongoose.Schema.Types.Mixed, default: null },
  after: { type: mongoose.Schema.Types.Mixed, default: null },
  meta: { type: mongoose.Schema.Types.Mixed, default: null },
  // Audit log retention: events expire 730 days after ts so the
  // per-user collection stays bounded. Restore points older than
  // that disappear with their events.
  ts: { type: Date, default: Date.now, index: true, expires: '730d' },
});

entrySchema.index({ userId: 1, date: 1 }, { unique: true });
entrySchema.index({ userId: 1, id: 1 }, { unique: true });
holidaySchema.index({ userId: 1, date: 1 }, { unique: true });
auditEventSchema.index({ userId: 1, ts: -1, _id: -1 });

export const User = mongoose.model('User', userSchema);
export const Entry = mongoose.model('Entry', entrySchema);
export const Holiday = mongoose.model('Holiday', holidaySchema);
export const Config = mongoose.model('Config', configSchema);
export const AuditEvent = mongoose.model('AuditEvent', auditEventSchema);
