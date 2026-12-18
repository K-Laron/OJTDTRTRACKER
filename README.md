# OJT DTR Tracker

Track daily training hours by account. Trainees record supervisor sign-off themselves. The app does not authenticate a supervisor.

## Windows setup

Install Node.js 22.12 or later and MongoDB. If MongoDB is outside `C:\Program Files\MongoDB\Server\8.2\bin`, update `scripts/Start-LocalMongoReplicaSet.ps1`.

```powershell
npm ci
.\Start-Tracker.bat
```

Open http://localhost:5000. Run `.\Stop-Tracker.bat` to stop the launcher services.

## Database and recovery

The launcher uses `mongodb://127.0.0.1:27018/ojt_dtr_tracker?replicaSet=rs0`. Manual runs default to port 27017. Check the target in `server/.env` before running maintenance from the repo root.

- For entries calculated under the schedule before 2026-03-09, preview changes with `node scripts/recalculate-dtr-derived-fields.mjs`. Add `--apply` to back up affected data under `output/backups/` and write corrections.
- For accounts created before scrypt, preview with `node scripts/migrate-legacy-passwords.mjs`. Add `--apply` to migrate.
- To recover a locked account, supply the new password through `NEW_PASSWORD` and run `node scripts/reset-password.mjs <username>`. This signs out existing sessions.

Keep the server on loopback unless a local TLS proxy protects it. Add any custom browser origin to `CORS_ORIGINS` in `server/.env`.
