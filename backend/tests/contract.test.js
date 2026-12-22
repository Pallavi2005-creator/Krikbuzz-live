/** Contract tests for the endpoints the judges call, against a real Postgres. */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { upsertAdmin } from '../src/services/authService.js';
import { insertDemoBalls, resetDb, testPool } from './helpers.js';

let pool;
let app;

beforeAll(() => {
  pool = testPool();
  app = createApp({ db: pool, bus: createBus(), logger });
});
afterAll(() => pool.end());
beforeEach(() => resetDb(pool));

const signup = (body) => request(app).post('/api/auth/signup').send(body);
const fan = { email: 'fan@example.com', password: 'cricket123', name: 'Asha' };

async function tokenFor(user) {
  const res = await signup(user);
  return res.body.token;
}

async function adminToken() {
  await upsertAdmin(pool, { email: 'admin@example.com', password: 'admin-pass-123', name: 'Admin' });
  const res = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'admin-pass-123' });
  return res.body.token;
}

describe('GET /api/health', () => {
  it('returns { status: "ok" }', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });
});

describe('auth', () => {
  it('signs up a fan and returns a token and the user', async () => {
    const res = await signup(fan);
    expect(res.status).toBe(201);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({ email: 'fan@example.com', name: 'Asha', role: 'fan' });
    expect(res.body.user.id).toBeTruthy();
    expect(res.body.user.password_hash).toBeUndefined();
  });

  it('never lets a signup choose its role', async () => {
    const res = await signup({ ...fan, role: 'admin' });
    expect(res.body.user.role).toBe('fan');
  });

  it('rejects a duplicate email, case-insensitively, with 409', async () => {
    await signup(fan);
    const res = await signup({ ...fan, email: 'FAN@Example.com' });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/already exists/);
  });

  it.each([
    [{ ...fan, email: 'not-an-email' }, /email/],
    [{ ...fan, password: 'short' }, /password/],
    [{ ...fan, name: '' }, /name/],
    [{}, /email/],
  ])('validates input (%o) with 400', async (body, message) => {
    const res = await signup(body);
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(message);
  });

  it('logs in with the right password and returns a token', async () => {
    await signup(fan);
    const res = await request(app).post('/api/auth/login').send({ email: 'Fan@example.com', password: 'cricket123' });
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(res.body.user).toMatchObject({ email: 'fan@example.com', role: 'fan' });
  });

  it('rejects a wrong password or unknown email with 401', async () => {
    await signup(fan);
    const wrong = await request(app).post('/api/auth/login').send({ email: fan.email, password: 'wrong-password' });
    const unknown = await request(app).post('/api/auth/login').send({ email: 'nobody@example.com', password: 'cricket123' });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error).toBe(unknown.body.error);
  });

  it('rejects malformed JSON with 400', async () => {
    const res = await request(app).post('/api/auth/login').set('content-type', 'application/json').send('{bad json');
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/JSON/);
  });
});

describe('GET /api/matches', () => {
  it('lists the demo match with its live score', async () => {
    await insertDemoBalls(pool, 20);
    const res = await request(app).get('/api/matches');
    expect(res.status).toBe(200);
    const demo = res.body.matches.find((m) => m.id === 'demo');
    expect(demo).toMatchObject({ id: 'demo', status: 'live', gameNo: 1, lastSeq: 20 });
    expect(demo.score).toMatchObject({ runs: expect.any(Number), wickets: expect.any(Number), overs: expect.any(String) });
  });
});

describe('GET /api/matches/:id/balls?since=', () => {
  it('returns every ball after since, in order, with no gaps', async () => {
    await insertDemoBalls(pool, 30);
    const res = await request(app).get('/api/matches/demo/balls?since=10');
    expect(res.status).toBe(200);
    expect(res.body.balls.map((b) => b.seq)).toEqual(Array.from({ length: 20 }, (_, i) => i + 11));
    expect(res.body).toMatchObject({ next: 30, hasMore: false });
    expect(res.body.balls[0]).toMatchObject({ seq: 11, matchId: 'demo', innings: 1, over: expect.any(Number), runs: expect.any(Number) });
  });

  it('returns all balls when since is 0 or missing, and none when caught up', async () => {
    await insertDemoBalls(pool, 12);
    expect((await request(app).get('/api/matches/demo/balls')).body.balls).toHaveLength(12);
    expect((await request(app).get('/api/matches/demo/balls?since=0')).body.balls).toHaveLength(12);
    expect((await request(app).get('/api/matches/demo/balls?since=12')).body.balls).toEqual([]);
  });

  it('pages with limit and a next cursor', async () => {
    await insertDemoBalls(pool, 25);
    const first = await request(app).get('/api/matches/demo/balls?since=0&limit=10');
    expect(first.body).toMatchObject({ next: 10, hasMore: true });
    const second = await request(app).get(`/api/matches/demo/balls?since=${first.body.next}&limit=100`);
    expect(second.body.balls[0].seq).toBe(11);
    expect(second.body.hasMore).toBe(false);
  });

  it.each(['-1', 'abc', '1.5'])('rejects since=%s with 400', async (since) => {
    const res = await request(app).get(`/api/matches/demo/balls?since=${since}`);
    expect(res.status).toBe(400);
  });

  it('returns 404 for an unknown match', async () => {
    const res = await request(app).get('/api/matches/nope/balls?since=0');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Match not found' });
  });
});

describe('GET /api/matches/:id/scorecard', () => {
  it('matches the totals stored on the last ball', async () => {
    const rows = await insertDemoBalls(pool, 40);
    const last = rows[rows.length - 1];
    const res = await request(app).get('/api/matches/demo/scorecard');
    expect(res.status).toBe(200);
    const inn = res.body.scorecard.innings.find((i) => i.innings === last.innings);
    expect(inn).toMatchObject({ runs: last.total_runs, wickets: last.total_wickets, legalBalls: last.legal_balls });
  });
});

describe('POST /api/matches/:id/simulate', () => {
  it('requires a token (401)', async () => {
    const res = await request(app).post('/api/matches/demo/simulate').send({ action: 'pause' });
    expect(res.status).toBe(401);
  });

  it('rejects an invalid token (401)', async () => {
    const res = await request(app).post('/api/matches/demo/simulate').set('Authorization', 'Bearer not.a.token').send({ action: 'pause' });
    expect(res.status).toBe(401);
  });

  it('forbids fans (403)', async () => {
    const token = await tokenFor(fan);
    const res = await request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${token}`).send({ action: 'pause' });
    expect(res.status).toBe(403);
  });

  it('lets an admin pause, resume, change speed and reset', async () => {
    const token = await adminToken();
    const call = (body) => request(app).post('/api/matches/demo/simulate').set('Authorization', `Bearer ${token}`).send(body);

    const paused = await call({ action: 'pause' });
    expect(paused.status).toBe(200);
    expect(paused.body.match.simulator.state).toBe('paused');

    expect((await call({ action: 'resume' })).body.match.simulator.state).toBe('running');
    expect((await call({ action: 'speed', msPerBall: 1000 })).body.match.simulator.msPerBall).toBe(1000);
    expect((await call({ action: 'speed', msPerBall: 100 })).status).toBe(400);
    expect((await call({ action: 'speed' })).status).toBe(400);
    expect((await call({ action: 'explode' })).status).toBe(400);

    const before = (await pool.query("SELECT reset_token FROM matches WHERE id = 'demo'")).rows[0].reset_token;
    expect((await call({ action: 'reset' })).status).toBe(200);
    const after = (await pool.query("SELECT reset_token FROM matches WHERE id = 'demo'")).rows[0].reset_token;
    expect(after).toBe(before + 1);
  });

  it('returns 404 for an unknown match (admin)', async () => {
    const token = await adminToken();
    const res = await request(app).post('/api/matches/nope/simulate').set('Authorization', `Bearer ${token}`).send({ action: 'pause' });
    expect(res.status).toBe(404);
  });
});

describe('unknown routes', () => {
  it('return a JSON 404', async () => {
    const res = await request(app).get('/api/nothing-here');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
  });
});
