/**
 * Runtime configuration, read once from environment variables (.env in development).
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

dotenv.config({ quiet: true });

const int = (value, fallback) => {
  const n = Number.parseInt(value ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: int(process.env.PORT, 8080),
  logLevel: process.env.LOG_LEVEL || 'info',
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres:postgres@localhost:54329/krikbuzz',
  databaseSsl: process.env.DATABASE_SSL === 'true',
  dbPoolMax: int(process.env.DB_POOL_MAX, 10),
  autoMigrate: process.env.AUTO_MIGRATE !== 'false',
  redisUrl: process.env.REDIS_URL || '',
  corsOrigins: (process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  websiteDir: process.env.WEBSITE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'frontend', 'dist'),
  trustProxy: int(process.env.TRUST_PROXY_HOPS, 1),
  keepGames: int(process.env.KEEP_GAMES, 200),
  jwtSecret: process.env.JWT_SECRET || '',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  authRateLimit: int(process.env.AUTH_RATE_LIMIT, 300),
  bcryptRounds: int(process.env.BCRYPT_ROUNDS, 10),
  adminEmail: process.env.ADMIN_EMAIL || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  adminName: process.env.ADMIN_NAME || 'Admin',
  ws: {
    heartbeatMs: int(process.env.WS_HEARTBEAT_MS, 20_000),
    maxBufferedBytes: int(process.env.WS_MAX_BUFFERED_BYTES, 1_000_000),
    metricsLogMs: int(process.env.WS_METRICS_LOG_MS, 60_000),
  },
  chat: {
    limit: int(process.env.CHAT_RATE_LIMIT, 5),
    windowMs: int(process.env.CHAT_RATE_WINDOW_MS, 10_000),
  },
  ask: {
    limit: int(process.env.ASK_RATE_LIMIT, 10),
    windowMs: int(process.env.ASK_RATE_WINDOW_MS, 60_000),
  },
  sim: {
    enabled: process.env.SIM_ENABLED !== 'false',
    matchId: 'demo',
    msPerBall: int(process.env.SIM_MS_PER_BALL, 2500),
    oversPerInnings: int(process.env.SIM_OVERS_PER_INNINGS, 20),
    lockRetryMs: int(process.env.SIM_LOCK_RETRY_MS, 1000),
  },
};

/** Fail fast on settings that would make the server insecure or broken. */
export function assertConfig() {
  if (config.jwtSecret.length < 32) {
    throw new Error('JWT_SECRET must be set to a random string of at least 32 characters');
  }
  if (config.sim.msPerBall < 100 || config.sim.msPerBall > 3000) {
    throw new Error('SIM_MS_PER_BALL must be between 100 and 3000 (the demo needs a ball at least every 3 s)');
  }
  if (config.keepGames < 2) throw new Error('KEEP_GAMES must be at least 2');
  if (config.sim.oversPerInnings < 1 || config.sim.oversPerInnings > 50) {
    throw new Error('SIM_OVERS_PER_INNINGS must be between 1 and 50');
  }
}
