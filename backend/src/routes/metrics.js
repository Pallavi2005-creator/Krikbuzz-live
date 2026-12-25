/** GET /api/metrics (admin): clients, fan-out times, replays and AI usage of this instance. */
import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';

export function metricsRouter(db, getMetrics, getAiMetrics) {
  const router = Router();
  router.get('/', requireAuth(db), requireRole('admin'), (_req, res) => {
    res.json({ realtime: getMetrics(), ...(getAiMetrics ? { ai: getAiMetrics() } : {}) });
  });
  return router;
}
