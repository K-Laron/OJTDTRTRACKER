import { Router } from 'express';
import { requireAuth } from '../middleware/require-auth.js';
import * as entries from '../services/entry.service.js';
import * as holidays from '../services/holiday.service.js';
import * as config from '../services/config.service.js';
import { sendErrorResponse } from './errors.js';
import { getResourceVersion } from '../resource-version.js';
import { sendCachedJson } from '../payload-cache.js';

const router = Router();
router.use(requireAuth);

// One-request initial load: entries + holidays + config in parallel on the
// server, one auth check, one round trip. The composite version ETag lets
// reloads revalidate to a 304 until any resource changes.
router.get('/', async (req, res) => {
  try {
    const version = [
      getResourceVersion(req.userId, 'entries'),
      getResourceVersion(req.userId, 'holidays'),
      getResourceVersion(req.userId, 'config'),
    ].join('.');
    await sendCachedJson(req, res, {
      key: `${req.userId}:bootstrap`,
      version,
      etag: `"bootstrap-${version.replaceAll('.', '-')}"`,
      compute: async () => {
        const [entriesList, holidaysList, cfg] = await Promise.all([
          entries.listEntries(req.userId, {}),
          holidays.listHolidays(req.userId, {}),
          config.getConfig(req.userId),
        ]);
        return { entries: entriesList, holidays: holidaysList, config: cfg };
      },
    });
  } catch (err) {
    sendErrorResponse(res, err, 'Failed to fetch bootstrap data', 'Bootstrap error:');
  }
});

export default router;
