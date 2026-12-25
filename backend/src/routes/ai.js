/**
 * AI endpoints, mounted under /api/matches/:id
 *   POST /ask {question}   -> { answer, grounded, refused, facts, intent, source }; 429 over the limit
 *   GET  /summary?game=    -> { summaries: [...] }, newest first
 */
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { optionalAuth } from '../middleware/auth.js';
import { loadMatch } from '../middleware/loadMatch.js';
import { getSummaries } from '../ai/inningsSummary.js';

const askBody = z.object({
  question: z.string().transform((s) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).pipe(z.string().min(1, 'must not be empty').max(300)),
});
const summaryQuery = z.object({ game: z.coerce.number().int().min(1).max(2_147_483_647).optional() });

export function aiRouter({ db, ask, askLimiter }) {
  const router = Router({ mergeParams: true });
  const match = loadMatch(db);

  router.post('/ask', optionalAuth(db), match, async (req, res) => {
    const { question } = askBody.parse(req.body ?? {});
    const rate = await askLimiter.hit(req.user ? `ask:user:${req.user.id}` : `ask:ip:${req.ip}`);
    if (!rate.allowed) {
      const retryAfter = Math.max(1, Math.ceil(rate.retryAfterMs / 1000));
      res.set('Retry-After', String(retryAfter));
      throw new HttpError(429, `Too many questions. Try again in ${retryAfter} s`, { retryAfter });
    }
    res.json(await ask.ask(req.match, question));
  });

  router.get('/summary', match, async (req, res) => {
    const { game } = summaryQuery.parse(req.query);
    res.json({ summaries: await getSummaries(db, req.match.id, game ?? null) });
  });

  return router;
}
