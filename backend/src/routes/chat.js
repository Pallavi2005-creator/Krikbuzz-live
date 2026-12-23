/**
 * Fan chat, mounted under /api/matches/:id
 *   GET  /chat?limit=50     recent messages, oldest first
 *   POST /chat {text}       auth; 201, 422 blocked by moderation, 429 over the rate limit
 */
import { Router } from 'express';
import { z } from 'zod';
import { HttpError } from '../errors.js';
import { requireAuth } from '../middleware/auth.js';
import { loadMatch } from '../middleware/loadMatch.js';
import { addChatMessage, getRecentChat } from '../services/chatService.js';

const MAX_CHARS = 280;
const chatBody = z.object({
  text: z
    .string()
    // Control characters are never useful in chat, and Postgres cannot store NUL.
    .transform((s) => s.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim())
    .refine((s) => s.length > 0, 'must not be empty')
    .refine((s) => [...s].length <= MAX_CHARS, `must be at most ${MAX_CHARS} characters`),
});
const chatQuery = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50) });

export function chatRouter({ db, broadcaster, moderator, chatLimiter }) {
  const router = Router({ mergeParams: true });
  const match = loadMatch(db);

  router.get('/chat', match, async (req, res) => {
    const { limit } = chatQuery.parse(req.query);
    res.json({ messages: await getRecentChat(db, req.match.id, limit) });
  });

  router.post('/chat', requireAuth(db), match, async (req, res) => {
    const { text } = chatBody.parse(req.body ?? {});
    // Before moderation: blocked messages count too, so abuse (and Phase 3 AI calls) cannot be spammed.
    const rate = await chatLimiter.hit(`chat:${req.user.id}`);
    if (!rate.allowed) {
      const retryAfter = Math.max(1, Math.ceil(rate.retryAfterMs / 1000));
      res.set('Retry-After', String(retryAfter));
      throw new HttpError(429, `You are sending messages too fast. Try again in ${retryAfter} s`, { retryAfter });
    }
    const verdict = await moderator.moderate(text, { matchId: req.match.id, userId: req.user.id });
    if (!verdict.allowed) {
      req.log?.info({ userId: req.user.id, category: verdict.category }, 'chat message blocked');
      throw new HttpError(422, 'Message blocked by moderation', { reason: verdict.reason, category: verdict.category });
    }
    const message = await addChatMessage(db, { matchId: req.match.id, user: req.user, text });
    broadcaster.publish(req.match.id, { type: 'chat', ...message });
    res.status(201).json({ message });
  });

  return router;
}
