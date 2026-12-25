/** Redis connections (REDIS_URL, redis:// or rediss:// for Upstash). Null when it is not set. */
import { Redis } from 'ioredis';

/** @returns {{ commands: Redis, subscriber: Redis, close: () => Promise<void> } | null} */
export function connectRedis(url, logger) {
  if (!url) return null;
  const log = logger.child({ component: 'redis' });
  const open = (role) => {
    const client = new Redis(url, {
      // Fail fast instead of queueing: every caller has a local fallback.
      enableOfflineQueue: role === 'subscriber',
      maxRetriesPerRequest: role === 'subscriber' ? null : 1,
      commandTimeout: role === 'subscriber' ? undefined : 1000,
      retryStrategy: (attempt) => Math.min(200 * 2 ** attempt, 5000),
    });
    let down = false;
    client.on('error', (err) => {
      if (!down) log.error({ role, reason: err.code || err.message }, 'redis unavailable, using local fallbacks');
      down = true;
    });
    client.on('ready', () => {
      log.info({ role }, 'redis connected');
      down = false;
    });
    return client;
  };
  const commands = open('commands'); // a subscribed connection cannot run other commands
  const subscriber = open('subscriber');
  return {
    commands,
    subscriber,
    async close() {
      commands.disconnect();
      subscriber.disconnect();
    },
  };
}
