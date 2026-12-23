/**
 * Predictions, mounted under /api/matches/:id
 *   POST /predictions {innings, over, bucket}   auth; 201, 409 already predicted, 423 locked
 *   GET  /predictions/me?game=                  auth
 *   GET  /predictions/window                    which over is open now
 *   GET  /leaderboard?game=&limit=
 */
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth.js';
import { loadMatch } from '../middleware/loadMatch.js';
import { BUCKETS } from '../services/predictionRules.js';
import { getLeaderboard, getPredictionWindow, getUserPredictions, placePrediction } from '../services/predictionService.js';

const predictionBody = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(50),
  bucket: z.enum(BUCKETS),
});
const MAX_INT = 2_147_483_647;
const gameQuery = z.object({
  game: z.coerce.number().int().min(1).max(MAX_INT).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export function predictionsRouter(db) {
  const router = Router({ mergeParams: true });
  const auth = requireAuth(db);
  const match = loadMatch(db);

  router.post('/predictions', auth, match, async (req, res) => {
    const input = predictionBody.parse(req.body ?? {});
    const prediction = await placePrediction(db, { matchId: req.match.id, userId: req.user.id, ...input });
    res.status(201).json({ prediction });
  });

  router.get('/predictions/me', auth, match, async (req, res) => {
    const { game } = gameQuery.parse(req.query);
    res.json({ gameNo: game ?? req.match.game_no, predictions: await getUserPredictions(db, req.match, req.user.id, game) });
  });

  router.get('/predictions/window', match, async (req, res) => {
    res.json({ window: await getPredictionWindow(db, req.match) });
  });

  router.get('/leaderboard', match, async (req, res) => {
    const { game, limit } = gameQuery.parse(req.query);
    const gameNo = game ?? req.match.game_no;
    res.json({ gameNo, leaderboard: await getLeaderboard(db, req.match.id, gameNo, limit) });
  });

  return router;
}
