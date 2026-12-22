/**
 * Match endpoints:
 *   GET  /api/matches
 *   GET  /api/matches/:id
 *   GET  /api/matches/:id/balls?since=<seq>&limit=<n>  -> { balls, next, hasMore }
 *   GET  /api/matches/:id/scorecard?game=<n>
 *   POST /api/matches/:id/simulate (admin)  { action: start|pause|resume|reset|speed, msPerBall? }
 */
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import {
  buildScorecard, getBallsSince, getMatchRow, listMatchRows, toApiMatch,
} from '../services/matchService.js';

export const BALLS_DEFAULT_LIMIT = 5000;
export const BALLS_MAX_LIMIT = 10000;

const ballsQuery = z.object({
  since: z.coerce.number({ invalid_type_error: 'must be a number' }).int('must be an integer').min(0, 'must be 0 or more').default(0),
  limit: z.coerce.number().int().min(1).max(BALLS_MAX_LIMIT).default(BALLS_DEFAULT_LIMIT),
});

const scorecardQuery = z.object({ game: z.coerce.number().int().min(1).optional() });

const simulateBody = z
  .object({
    action: z.enum(['start', 'pause', 'resume', 'reset', 'speed']),
    msPerBall: z.number().int().min(500, 'must be at least 500').max(3000, 'must be at most 3000 (a ball every 3 s or faster)').optional(),
  })
  .refine((v) => v.action !== 'speed' || v.msPerBall !== undefined, { message: 'msPerBall is required for speed', path: ['msPerBall'] });

export function matchesRouter(db, bus) {
  const router = Router();
  const auth = requireAuth(db);

  async function loadMatch(req, _res, next) {
    const match = await getMatchRow(db, req.params.id);
    if (!match) throw new HttpError(404, 'Match not found');
    req.match = match;
    next();
  }

  router.get('/', async (_req, res) => {
    const rows = await listMatchRows(db);
    const matches = await Promise.all(rows.map(async (m) => toApiMatch(m, await buildScorecard(db, m))));
    res.json({ matches });
  });

  router.get('/:id', loadMatch, async (req, res) => {
    res.json({ match: toApiMatch(req.match, await buildScorecard(db, req.match)) });
  });

  router.get('/:id/balls', loadMatch, async (req, res) => {
    const { since, limit } = ballsQuery.parse(req.query);
    const page = await getBallsSince(db, req.match.id, since, limit);
    res.json(page);
  });

  router.get('/:id/scorecard', loadMatch, async (req, res) => {
    const { game } = scorecardQuery.parse(req.query);
    const gameNo = game ?? req.match.game_no;
    if (gameNo > req.match.game_no) throw new HttpError(404, 'Game not found');
    const scorecard = await buildScorecard(db, req.match, gameNo);
    res.json({ match: toApiMatch(req.match, scorecard), scorecard });
  });

  router.post('/:id/simulate', auth, requireRole('admin'), loadMatch, async (req, res) => {
    const { action, msPerBall } = simulateBody.parse(req.body ?? {});
    const updates = {
      start: "sim_state = 'running'",
      resume: "sim_state = 'running'",
      pause: "sim_state = 'paused'",
      reset: "sim_state = 'running', reset_token = reset_token + 1",
      speed: 'ms_per_ball = $2',
    };
    const params = action === 'speed' ? [req.match.id, msPerBall] : [req.match.id];
    const { rows: [match] } = await db.query(
      `UPDATE matches SET ${updates[action]}, updated_at = now() WHERE id = $1 RETURNING *`,
      params,
    );
    req.log?.info({ action, msPerBall, by: req.user.id }, 'simulator control');
    bus.emit('sim_control', { matchId: match.id, action, msPerBall: match.ms_per_ball, state: match.sim_state });
    res.json({ ok: true, action, match: toApiMatch(match) });
  });

  return router;
}
