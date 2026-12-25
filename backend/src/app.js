/** Express application (no listening): used by the server and by the contract tests. */
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import { cors } from './middleware/cors.js';
import { website } from './website.js';
import { errorHandler, notFound } from './errors.js';
import { healthRouter } from './routes/health.js';
import { authRouter } from './routes/auth.js';
import { matchesRouter } from './routes/matches.js';
import { predictionsRouter } from './routes/predictions.js';
import { chatRouter } from './routes/chat.js';
import { metricsRouter } from './routes/metrics.js';
import { aiRouter } from './routes/ai.js';
import { AskService } from './ai/ask.js';
import { LlmService } from './llm/llmService.js';
import { config } from './config.js';
import { createBroadcaster } from './realtime/broadcaster.js';
import { createMemoryRateLimiter } from './services/rateLimiter.js';
import { createModerator } from './services/moderation.js';

/**
 * @param {{ db: import('pg').Pool, bus: import('node:events').EventEmitter, logger: any,
 *           broadcaster?: any, moderator?: any, chatLimiter?: any, askLimiter?: any,
 *           ask?: AskService, getMetrics?: () => object, getAiMetrics?: () => object,
 *           corsOrigins?: string[], websiteDir?: string }} deps
 */
export function createApp({
  db,
  bus,
  logger,
  broadcaster = createBroadcaster(),
  moderator = createModerator(),
  chatLimiter = createMemoryRateLimiter(config.chat),
  askLimiter = createMemoryRateLimiter(config.ask),
  ask = new AskService({ db, logger, llm: new LlmService({ providers: [], logger }) }),
  getMetrics = () => ({}),
  getAiMetrics = null,
  corsOrigins = [],
  websiteDir = null,
}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(helmet({
    crossOriginEmbedderPolicy: false,
    contentSecurityPolicy: {
      directives: { 'connect-src': ["'self'", 'ws:', 'wss:'], 'upgrade-insecure-requests': null }, // also served over plain http locally
    },
  }));
  if (corsOrigins.length) app.use('/api', cors(corsOrigins));
  app.use(
    pinoHttp({
      logger,
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customProps: () => ({ component: 'http' }),
    }),
  );
  app.use(express.json({ limit: '16kb' }));

  app.use('/api/health', healthRouter());
  app.use('/api/auth', authRouter(db));
  app.use('/api/matches', matchesRouter(db, bus));
  app.use('/api/matches/:id', predictionsRouter(db));
  app.use('/api/matches/:id', chatRouter({ db, broadcaster, moderator, chatLimiter }));
  app.use('/api/matches/:id', aiRouter({ db, ask, askLimiter }));
  app.use('/api/metrics', metricsRouter(db, getMetrics, getAiMetrics));
  app.use('/api', notFound);
  const site = websiteDir && website(websiteDir);
  if (site) app.use(site);
  app.use(notFound);

  app.use(errorHandler(logger));
  return app;
}
