import { Router } from 'express';
import { requireAuth } from '../middleware/require-auth.js';
import { readAuditEvent, readAuditEvents } from '../services/audit.service.js';
import { sendErrorResponse } from './errors.js';

const router = Router();
router.use(requireAuth);

router.get('/', async (req, res) => {
  try {
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const events = await readAuditEvents(req.userId, limit);
    res.json(events);
  } catch (err) {
    sendErrorResponse(res, err, 'Failed to fetch audit log', 'Fetch audit log error:');
  }
});

// Full event with inline snapshots, fetched only when a list row is opened
// or restored. List responses carry deferred summaries instead (see
// audit.service.js).
router.get('/:id', async (req, res) => {
  try {
    const event = await readAuditEvent(req.userId, req.params.id);
    if (!event) return res.status(404).json({ error: 'Audit event not found' });
    return res.json(event);
  } catch (err) {
    return sendErrorResponse(res, err, 'Failed to fetch audit event', 'Fetch audit event error:');
  }
});

export default router;
