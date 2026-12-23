/** GET /api/metrics (admin): connected clients, fan-out times and replay counters of this instance. */
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';

export function metricsRouter(db, getMetrics) {
  const router = Router();
  router.get('/', requireAuth(db), requireRole('admin'), (_req, res) => {
    res.json({ realtime: getMetrics() });
  });
  return router;
}
