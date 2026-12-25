/** Serving the website, calls from another origin, old-game clean-up and the shared Redis pieces. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { connectRedis } from '../src/redis/redis.js';
import { createRedisCache } from '../src/redis/redisCache.js';
import { createRedisRateLimiter } from '../src/redis/redisRateLimiter.js';
import { pruneOldGames } from '../src/services/retention.js';
import { startFakeRedis } from './fakeRedis.js';
import { insertDemoBalls, resetDb, testPool } from './helpers.js';

let pool;
let dir;
beforeAll(async () => {
  pool = testPool();
  await resetDb(pool);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'krikbuzz-site-'));
  fs.mkdirSync(path.join(dir, 'assets'));
  fs.writeFileSync(path.join(dir, 'index.html'), '<title>site</title>');
  fs.writeFileSync(path.join(dir, 'assets', 'app-1.js'), '1');
});
afterAll(async () => {
  fs.rmSync(dir, { recursive: true, force: true });
  await pool.end();
});
const app = (options) => createApp({ db: pool, bus: createBus(), logger, ...options });

describe('website', () => {
  it('serves pages for client routes, caches assets, and keeps JSON 404s for the API and missing files', async () => {
    const site = app({ websiteDir: dir });
    for (const url of ['/', '/match/demo']) {
      const res = await request(site).get(url).expect(200, '<title>site</title>');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toContain("script-src 'self'");
    }
    expect((await request(site).get('/assets/app-1.js').expect(200)).headers['cache-control']).toContain('immutable');
    await request(site).get('/assets/old.js').expect(404, { error: 'Not found' });
    await request(site).get('/api/nope').expect(404, { error: 'Not found' });
  });
  it('works without a built website', () => request(app({ websiteDir: path.join(dir, 'none') })).get('/').expect(404, { error: 'Not found' }));
});

describe('CORS', () => {
  const site = () => app({ corsOrigins: ['https://fans.vercel.app', 'https://fans-*.vercel.app'] });
  it('answers listed origins, including preflight requests', async () => {
    for (const origin of ['https://fans.vercel.app', 'https://fans-git-main.vercel.app']) {
      const res = await request(site()).get('/api/health').set('Origin', origin).expect(200);
      expect(res.headers['access-control-allow-origin']).toBe(origin);
    }
    const res = await request(site()).options('/api/matches/demo/chat').set({ Origin: 'https://fans.vercel.app', 'Access-Control-Request-Method': 'POST' }).expect(204);
    expect(res.headers['access-control-allow-headers']).toContain('authorization');
  });
  it('ignores everyone else', async () => {
    for (const origin of ['https://evil.example', 'https://fans.vercel.app.evil.example', 'http://fans.vercel.app', 'https://fans-x.evil.example/.vercel.app']) {
      expect((await request(site()).get('/api/health').set('Origin', origin)).headers['access-control-allow-origin']).toBeUndefined();
    }
  });
});

it('deletes only games older than the newest N', async () => {
  await insertDemoBalls(pool, 30);
  expect(await pruneOldGames(pool, 'demo', 5, 5)).toBe(0);
  expect(await pruneOldGames(pool, 'demo', 6, 5)).toBe(30);
});

describe('Redis pieces', () => {
  it('limits across instances and never counts refused hits; falls back when Redis is gone', async () => {
    const server = await startFakeRedis();
    const [one, two] = [connectRedis(server.url, logger), connectRedis(server.url, logger)];
    await Promise.all([one, two].map((r) => new Promise((resolve) => { r.commands.once('ready', resolve); })));
    let time = 1000;
    const limiter = (redis) => createRedisRateLimiter({ redis, limit: 2, windowMs: 1000, now: () => time });
    const [a, b] = [limiter(one), limiter(two)];
    expect([(await a.hit('k')).allowed, (await b.hit('k')).allowed]).toEqual([true, true]);
    time = 1400;
    expect(await a.hit('k')).toEqual({ allowed: false, retryAfterMs: 600 });
    time = 2001;
    expect((await b.hit('k')).allowed).toBe(true);

    const cache = (redis) => createRedisCache({ redis, prefix: 'c:', ttlMs: 1000 });
    await cache(one).set('x', { allowed: true });
    expect(await cache(two).get('x')).toEqual({ allowed: true });

    await server.close();
    expect((await a.hit('other')).allowed).toBe(true);
    expect(await cache(one).get('x')).toBeNull();
    await Promise.all([one.close(), two.close()]);
  });
});
