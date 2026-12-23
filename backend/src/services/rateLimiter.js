/**
 * Sliding-window rate limiter (a log of hit times per key, so there is no burst at window edges).
 * hit() is async so Phase 4 can use a Redis version with the same contract, shared by instances.
 */
export function createMemoryRateLimiter({ limit, windowMs, now = Date.now }) {
  const hits = new Map(); // key -> timestamps, oldest first
  let lastSweep = now();

  function sweep(t) {
    if (t - lastSweep < windowMs * 6) return;
    lastSweep = t;
    for (const [key, times] of hits) if (times[times.length - 1] <= t - windowMs) hits.delete(key);
  }

  return {
    /** Counts a hit if allowed. Refused hits are not counted, so waiting retryAfterMs is always enough. */
    async hit(key) {
      const t = now();
      sweep(t);
      const recent = (hits.get(key) || []).filter((time) => time > t - windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { allowed: false, retryAfterMs: recent[0] + windowMs - t };
      }
      recent.push(t);
      hits.set(key, recent);
      return { allowed: true, retryAfterMs: 0 };
    },
  };
}
