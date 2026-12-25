/**
 * Sliding-window limiter shared by all instances: a sorted set of hit times per key. In one
 * transaction the hit is added and ranked; if it is past the limit it is removed again, so refused
 * hits are not counted. If Redis is unavailable, the in-memory limiter takes over.
 */
import { randomUUID } from 'node:crypto';
import { createMemoryRateLimiter } from '../services/rateLimiter.js';

export function createRedisRateLimiter({ redis, limit, windowMs, now = Date.now }) {
  const fallback = createMemoryRateLimiter({ limit, windowMs, now });
  return {
    async hit(key) {
      const t = now();
      const name = `krikbuzz:rate:${key}`;
      const member = `${t}:${randomUUID()}`;
      let results;
      try {
        results = await redis.commands
          .multi()
          .zremrangebyscore(name, '-inf', t - windowMs)
          .zadd(name, t, member)
          .zrank(name, member)
          .zrange(name, 0, 0, 'WITHSCORES')
          .pexpire(name, windowMs)
          .exec();
        const failed = results.find(([err]) => err);
        if (failed) throw failed[0];
      } catch {
        return fallback.hit(key);
      }
      const rank = results[2][1];
      if (rank < limit) return { allowed: true, retryAfterMs: 0 };
      await redis.commands.zrem(name, member).catch(() => {});
      const oldest = Number(results[3][1][1]);
      return { allowed: false, retryAfterMs: Math.max(1, oldest + windowMs - t) };
    },
  };
}
