/** POST /api/auth/signup and /api/auth/login -> { token, user }. */
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { login, signToken, signup, toApiUser } from '../services/authService.js';

const email = z.string().trim().toLowerCase().email('must be a valid email address').max(254);

const signupSchema = z.object({
  email,
  password: z.string().min(8, 'must be at least 8 characters').max(128),
  name: z.string().trim().min(1, 'is required').max(60),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1, 'is required').max(128),
});

export function authRouter(db) {
  const router = Router();
  router.use(
    rateLimit({
      windowMs: 15 * 60 * 1000,
      limit: config.authRateLimit,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      message: { error: 'Too many attempts, please try again later' },
    }),
  );

  router.post('/signup', async (req, res) => {
    const input = signupSchema.parse(req.body ?? {});
    const user = await signup(db, input);
    res.status(201).json({ token: signToken(user), user: toApiUser(user) });
  });

  router.post('/login', async (req, res) => {
    const input = loginSchema.parse(req.body ?? {});
    const user = await login(db, input);
    res.json({ token: signToken(user), user: toApiUser(user) });
  });

  return router;
}
