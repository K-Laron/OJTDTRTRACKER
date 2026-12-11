import dotenv from 'dotenv';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { connectDb } from './db.js';
import { migrateIndexes } from './migrate-indexes.js';
import { createApp } from './app.js';

dotenv.config();

// Serve the production build from this process when dist/ exists (the
// launcher builds once at startup). Pure API mode still works without it.
const distDir = fileURLToPath(new URL('../dist', import.meta.url));
const staticDir = existsSync(`${distDir}/index.html`) ? distDir : null;

const app = createApp({ staticDir });
const PORT = process.env.PORT || 5000;
const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/ojt_dtr_tracker';

connectDb(MONGODB_URI)
  .then(() => migrateIndexes().catch(err => console.error('Index migration error:', err)))
  .then(() => console.log('Connected to MongoDB'))
  .then(() => {
    if (staticDir) console.log(`Serving frontend from ${distDir}`);
  })
  .catch(err => console.error('MongoDB connection error:', err));

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
