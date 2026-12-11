# OJT DTR Tracker

OJT DTR Tracker is a local desktop daily time record system for OJT hour tracking. The current system is a browser app served by Vite on the frontend, an Express API on the backend, and MongoDB for persistence, with account-based login, PDF/Excel export, JSON backup/import, activity history, and Philippine holiday sync.

## What It Does

- Tracks AM and PM time in/out entries
- Tracks one day-level status per record: Present, Leave, Vacation, Holiday, No OJT, or Absent
- Recalculates rendered hours, overtime, late minutes, and undertime on the server
- Generates DTR views plus PDF and Excel exports with detailed filenames that include profile name, account username, covered period, and export date
- Supports login/registration, config updates, notification reminders, and auto-backup JSON downloads
- Requires a server-issued session token on every authenticated API call; a stored `userId` alone is not a session
- Supports holiday records, public-holiday sync, JSON export/import preview, activity templates, and batch status updates
- Supports activity history with restore actions for entries, holidays, config, and imports
- Pushes live updates to the frontend through `/api/sync`

## Runtime Architecture

- Frontend: Vite production build served by the Express backend itself on `http://localhost:5000` (the launcher builds once at startup; `npm run dev` on 5173 remains the development mode)
- Backend: Express API on port `5000`
- Database: MongoDB via Mongoose
- Export: `jspdf`, `jspdf-autotable`, `xlsx`
- Runtime logs: `.runtime/server.log` and `.runtime/vite.log`
- Runtime process state: `.runtime/tracker-pids.json`

## Project Layout

```text
OJT DTR TRACKER
├─ src/                    Frontend app, pages, store, router, styles, export helpers
├─ server/                 Express API, models, tracker core logic, tests
├─ scripts/                Windows PowerShell and Node helpers for startup and MongoDB
├─ mongo/                  Local MongoDB config for the optional workspace replica set
├─ public/                 Static assets and PWA files
├─ LOCAL_SETUP.md          Local Mongo and launcher notes for this workspace
├─ Start-Tracker.bat       Starts the app with hidden background services
├─ Stop-Tracker.bat        Stops the tracker services and local MongoDB helper
├─ package.json            Frontend scripts and shared dependencies
└─ README.md               Main project documentation
```

## Requirements

- Windows
- Node.js
- MongoDB installed locally
- `mongod.exe` available at `C:\Program Files\MongoDB\Server\8.2\bin\mongod.exe`, or update `scripts/Start-LocalMongoReplicaSet.ps1`

## Install

```powershell
npm install
```

## Daily Use

Recommended launcher flow:

```powershell
.\Start-Tracker.bat
```

That launcher:

- starts the optional workspace-local Mongo helper on port `27018`
- builds the frontend once, then starts the backend on port `5000` if it is not already listening; the backend serves the production bundle and the API from one process
- launches the backend with `MONGODB_URI=mongodb://127.0.0.1:27018/ojt_dtr_tracker?replicaSet=rs0`
- opens `http://localhost:5000`

To stop everything started by the launcher:

```powershell
.\Stop-Tracker.bat
```

## Direct Development Commands

Run the frontend only:

```powershell
npm run dev
```

Build the frontend:

```powershell
npm run build
```

Run tests:

```powershell
npm test
```

Run the backend manually:

```powershell
cd .\server
node .\server.js
```

## Verification

Drive the real app in an isolated stack with its own MongoDB database and ports 27019, 5010, and 5180:

```powershell
npm ci
npx playwright install chromium
npm run verify -- run auth
```

`run` accepts `auth`, `time-log`, `dashboard`, `dtr-export`, or `settings-backup`. It starts the stack when none is healthy, drives the feature through Playwright, writes screenshots and downloads to `output/verification/`, and tears the stack down. Use `npm run verify -- launch` and `npm run verify -- stop` to keep a stack for manual checks.

The Docker requirement, environment overrides, evidence standards, and the maintained feature map live in `.agents/skills/verify-ojt-dtr-tracker/SKILL.md`.

## MongoDB Connection Modes

Launcher mode and manual mode are different on purpose:

- `.\Start-Tracker.bat` and `scripts/Start-TrackerServices.ps1` force the backend to use the workspace-local replica set on `127.0.0.1:27018`.
- Manual backend runs still read `MONGODB_URI` from `server/.env` when present. If it is not set, the code falls back to:

```text
mongodb://localhost:27017/ojt_dtr_tracker
```

The bundled local Mongo helper started by `scripts/Start-LocalMongoReplicaSet.ps1` runs on `127.0.0.1:27018` with replica set `rs0`. That helper is the default database path for the launcher flow and remains available for manual runs if you point `server/.env` at the same replica-set URI.

Example local replica-set URI:

```text
mongodb://127.0.0.1:27018/ojt_dtr_tracker?replicaSet=rs0
```

## Main API Areas

- `/api/auth/register` and `/api/auth/login`
- `/api/entries`
- `/api/holidays`
- `/api/config`
- `/api/import/preview` and `/api/import`
- `/api/audit`
- `/api/sync`

## Main Scripts

- `Start-Tracker.bat`: launches the app in the background
- `Stop-Tracker.bat`: stops frontend, backend, and the local Mongo helper
- `scripts/Start-LocalMongoReplicaSet.ps1`: starts local MongoDB on port `27018`
- `scripts/Stop-LocalMongoReplicaSet.ps1`: stops the local MongoDB process on port `27018`
- `scripts/Start-TrackerServices.ps1`: hidden startup helper for backend and frontend
- `scripts/Stop-TrackerServices.ps1`: hidden shutdown helper for backend and frontend
- `scripts/ensure-local-mongo-rs.mjs`: initializes or verifies replica set `rs0`

## Current Capabilities

- Server-side validation and recalculation of entry totals
- Conflict detection and merge-aware stale update handling
- Import preview before full replace
- Larger JSON imports up to the backend request limit of `5 MB`
- Audit trail with restore actions
- Philippine public-holiday synchronization with cached retry backoff when the public API is unavailable
- DTR printing plus PDF and Excel export with detailed filenames
- Manual JSON export and auto-backup downloads with detailed filenames
- Reports, attendance summaries, and activity history
- Workday-aware completion forecasting that excludes future holidays, leave, vacation, and no-OJT dates
- Activity templates, reuse-previous-day helpers, batch status updates, summary-pack reporting, and data-quality alerts
- Browser notification reminders and configurable auto-backup cadence

## Day Status Rules

- `Present` days keep AM/PM time entries and contribute rendered hours.
- `Leave`, `Vacation`, `Holiday`, `No OJT`, and `Absent` days contribute `0` rendered hours.
- Completion forecasts skip future weekdays that are marked as holidays, leave, vacation, or no-OJT days.

## Notes

- This project is tuned for a local desktop workflow, but data is stored per account through the built-in login system.
- Generated folders such as `.runtime/`, `dist/`, `node_modules/`, and local Mongo data are not committed.
- `server/.env` is intentionally local-only and not committed.
- Entries stored before 2026-03-09 were derived against an 8-hour overtime
  threshold and the old split schedule. After changing those rules, run
  `node .\scripts\recalculate-dtr-derived-fields.mjs` to see which rows would
  change, then add `--apply` to write the corrections with a JSON backup in
  `output/backups/`.
- Sessions expire 7 days after sign-in. Changing a password or signing
  out revokes the server-side token, so other copies stop working.
- The server binds `127.0.0.1` by default. Set `HOST` in `server/.env`
  only behind a TLS-terminating proxy on the same host.
- Databases created before scrypt password hashing need a one-time
  migration before those users can sign in again:
  `node scripts/migrate-legacy-passwords.mjs` (dry run), then add
  `--apply`. The same passwords keep working after migration.
- There is no email-based password reset. An operator with database
  access can recover a locked-out account with
  `node scripts/reset-password.mjs <username> --password=<new-password>`,
  which also signs out existing sessions.
- Supervisor sign-off is recorded by the trainee, not verified through a
  supervisor account. Exports label it "as recorded by trainee".
- `CORS_ORIGINS` in `server/.env` is a comma-separated allowlist of browser
  origins allowed to call the API. It defaults to the Vite dev server on 5173,
  `npm run preview` on 4173, and the single-process production serve on 5000,
  on both localhost and 127.0.0.1. A request
  from any other origin is rejected with 403. If you serve the frontend from a
  different port, add that origin here.

## License

ISC
