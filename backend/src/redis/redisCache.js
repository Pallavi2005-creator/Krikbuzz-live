/** Small shared JSON cache. A miss and an error look the same: the caller just does the work. */
export function createRedisCache({ redis, prefix, ttlMs }) {
  return {
    async get(key) {
      try {
        const raw = await redis.commands.get(`${prefix}${key}`);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    async set(key, value) {
      await redis.commands.set(`${prefix}${key}`, JSON.stringify(value), 'PX', ttlMs).catch(() => {});
    },
  };
}
