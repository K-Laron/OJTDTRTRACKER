import { Router } from 'express';
import { requireAuth } from '../middleware/require-auth.js';
import * as imports from '../services/import.service.js';
import { isTransactionUnsupported } from '../db.js';
import { createRateLimiter, rateLimitKey } from '../middleware/rate-limit.js';

const router = Router();
router.use(requireAuth);
// Import replaces an entire account and snapshots it for audit. A human
// needs a handful of calls per minute; anything else is abuse or a bug.
router.use(createRateLimiter({ windowMs: 60_000, max: 20, keyFor: rateLimitKey }));

router.post('/preview', async (req, res) => {
  try {
    const result = await imports.previewImport(req.userId, req.body || {});
    res.json(result.body);
  } catch (err) {
    // Validation messages are written for clients in tracker-core. Cap the
    // length so a crafted value cannot ride back into a page or log line.
    const message = typeof err?.message === 'string' && err.message ? err.message.slice(0, 200) : 'Invalid import payload';
    res.status(400).json({ error: message });
  }
});

router.post('/', async (req, res) => {
  try {
    const result = await imports.applyImport(req.userId, req.body || {});
    res.json(result.body);
  } catch (err) {
    console.error('Import error:', err);
    if (isTransactionUnsupported(err)) {
      return res.status(500).json({ error: 'Import failed. Please try again later.' });
    }
    res.status(400).json({ error: 'Failed to import data. Check the file and try again.' });
  }
});

export default router;
