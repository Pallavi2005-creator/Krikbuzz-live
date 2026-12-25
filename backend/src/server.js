/**
 * Entry point: migrate, make sure the demo match exists, start the HTTP server and the
 * ball simulator. The WebSocket hub shares the HTTP server.
 */
import http from 'node:http';
import { assertConfig, config } from './config.js';
import { logger } from './logger.js';
import { createPool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { createBus } from './events/bus.js';
import { createApp } from './app.js';
import { ensureDemoMatch } from './services/matchService.js';
import { upsertAdmin } from './services/authService.js';
import { MatchSimulator } from './sim/simulator.js';
import { createBroadcaster } from './realtime/broadcaster.js';
import { RealtimeHub } from './realtime/hub.js';
import { MatchEvents } from './realtime/matchEvents.js';
import { providersFromEnv } from './llm/providers.js';
import { LlmService } from './llm/llmService.js';
import { CommentaryService } from './ai/commentary.js';
import { AskService } from './ai/ask.js';
import { SummaryService } from './ai/inningsSummary.js';
import { createLlmChecker, personalInfoChecker } from './ai/moderationLlm.js';
import { blocklistChecker, createModerator } from './services/moderation.js';

async function main() {
  assertConfig();
  const db = createPool();
  db.on('error', (err) => logger.error({ err }, 'idle database client error'));

  if (config.autoMigrate) await runMigrations(db, logger);
  await ensureDemoMatch(db, { msPerBall: config.sim.msPerBall, oversPerInnings: config.sim.oversPerInnings });
  if (config.adminEmail && config.adminPassword) {
    await upsertAdmin(db, { email: config.adminEmail, password: config.adminPassword, name: config.adminName });
  }

  const bus = createBus();
  const broadcaster = createBroadcaster();
  const hub = new RealtimeHub({ db, broadcaster, logger, ...config.ws });
  const llm = new LlmService({ providers: providersFromEnv(process.env), logger });
  if (llm.configured) logger.info({ providers: llm.providers.map((p) => `${p.name}:${p.model}`) }, 'AI enabled');
  else logger.warn('no LLM key set: commentary, answers and summaries use templates, chat uses the blocklist');

  const matchEvents = new MatchEvents({ db, bus, broadcaster, logger, summaries: new SummaryService({ db, llm, logger }) });
  matchEvents.start();
  await matchEvents.recover(config.sim.matchId);
  const commentary = new CommentaryService({ db, bus, broadcaster, llm, logger, hasViewers: (id) => hub.clientCount(id) > 0 });
  commentary.start();
  await commentary.recover(config.sim.matchId);
  const ask = new AskService({ db, llm, logger });
  const moderator = createModerator({ checkers: [blocklistChecker, personalInfoChecker, ...(llm.configured ? [createLlmChecker({ llm, logger })] : [])] });

  const app = createApp({
    db, bus, logger, broadcaster, moderator, ask,
    getMetrics: () => hub.getMetrics(),
    getAiMetrics: () => ({ llm: llm.getMetrics(), commentary: commentary.stats, ask: ask.stats }),
  });
  const server = http.createServer(app);
  hub.attach(server);

  const simulator = new MatchSimulator({
    pool: db,
    bus,
    logger,
    matchId: config.sim.matchId,
    oversPerInnings: config.sim.oversPerInnings,
    lockRetryMs: config.sim.lockRetryMs,
  });
  if (config.sim.enabled) simulator.start();

  await new Promise((resolve) => server.listen(config.port, resolve));
  logger.info({ port: config.port, simulator: config.sim.enabled }, 'Krikbuzz Live API listening');

  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    server.close();
    await simulator.stop();
    await matchEvents.stop();
    await commentary.stop();
    await hub.close();
    await db.end();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
