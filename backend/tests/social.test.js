/** Predictions, leaderboard, chat and metrics over HTTP, against a real Postgres. */
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { createBroadcaster } from '../src/realtime/broadcaster.js';
import { upsertAdmin } from '../src/services/authService.js';
import { getMatchRow } from '../src/services/matchService.js';
import { scoreFinishedOvers } from '../src/services/predictionService.js';
import { applyDelivery } from '../src/sim/engine.js';
import { matchUpdateFor, persistBall } from '../src/sim/persist.js';
import { TEAM_A } from '../src/sim/teams.js';
import { newGame, resetDb, testPool } from './helpers.js';

let pool;
let app;
let published;

beforeAll(() => { pool = testPool(); });
afterAll(() => pool.end());
beforeEach(async () => {
  await resetDb(pool, { oversPerInnings: 3 });
  published = [];
  const broadcaster = createBroadcaster();
  broadcaster.subscribe((matchId, message) => published.push(message));
  app = createApp({ db: pool, bus: createBus(), logger, broadcaster, getMetrics: () => ({ totalClients: 0 }) });
});

async function fan(name) {
  const res = await request(app).post('/api/auth/signup').send({ email: `${name}@example.com`, password: 'cricket123', name });
  return { ...res.body.user, token: res.body.token };
}
const post = (path, user, body) => {
  const req = request(app).post(`/api/matches/demo/${path}`);
  return (user ? req.set('Authorization', `Bearer ${user.token}`) : req).send(body);
};
const predict = (user, over, bucket = '6-10', innings = 1) => post('predictions', user, { innings, over, bucket });

/** Bowls scripted outcomes into the demo match, like the simulator. */
function bowler() {
  let state = newGame({ oversPerInnings: 3 });
  let started = false;
  return async (...outcomes) => {
    const client = await pool.connect();
    try {
      if (!started) {
        await client.query(`UPDATE matches SET game_no = 1, batting_first = $1, status = 'live' WHERE id = 'demo'`, [TEAM_A]);
        started = true;
      }
      for (const o of outcomes) {
        const res = applyDelivery(state, typeof o === 'number' ? { runsBat: o } : o);
        await persistBall(client, 'demo', res.ball, matchUpdateFor(res.state, res.events));
        state = res.state;
      }
    } finally {
      client.release();
    }
  };
}

describe('placing predictions', () => {
  it('requires a login', async () => {
    expect((await predict(null, 1)).status).toBe(401);
    expect((await request(app).get('/api/matches/demo/predictions/me')).status).toBe(401);
  });

  it('accepts an upcoming over and locks it at its first ball, even a wide', async () => {
    const [asha, ravi] = [await fan('asha'), await fan('ravi')];
    const bowl = bowler();
    await bowl(1);
    const ok = await predict(asha, 2);
    expect(ok.status).toBe(201);
    expect(ok.body.prediction).toMatchObject({ gameNo: 1, innings: 1, over: 2, bucket: '6-10', status: 'pending', points: null });

    const started = await predict(asha, 1);
    expect(started.status).toBe(423);
    expect(started.body.error).toMatch(/locked/);

    await bowl(0, 0, 0, 0, 0);
    expect((await predict(ravi, 2)).status).toBe(201); // over 1 finished, over 2 not started yet
    await bowl({ extraType: 'wide', extras: 1 });
    expect((await predict(await fan('late'), 2)).status).toBe(423);
  });

  it('allows one prediction per over, also for simultaneous requests', async () => {
    const asha = await fan('asha');
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) => predict(asha, 1, i % 2 ? '0-5' : '11+')));
    expect(results.map((r) => r.status).sort()).toEqual([201, ...Array(9).fill(409)]);
    expect((await pool.query('SELECT count(*)::int AS n FROM predictions')).rows[0].n).toBe(1);
    expect((await predict(asha, 1)).body.code).toBe('ALREADY_PREDICTED');
  });

  it('never accepts a prediction once the first ball is stored, under concurrency', async () => {
    const fans = await Promise.all(Array.from({ length: 12 }, (_, i) => fan(`fan${i}`)));
    const bowl = bowler();
    await bowl(0, 0, 0, 0, 0, 0);
    const [results] = await Promise.all([Promise.all(fans.map((f) => predict(f, 2))), bowl(4)]);
    for (const r of results) expect([201, 423]).toContain(r.status);
    // Row locks order everything: no stored prediction may be newer than the over's first ball.
    const { rows } = await pool.query(
      `SELECT count(*)::int AS stored, count(*) FILTER (WHERE p.created_at > b.created_at + interval '1 second')::int AS late
       FROM predictions p, (SELECT min(created_at) AS created_at FROM balls WHERE over_no = 2) b`,
    );
    expect(rows[0]).toEqual({ stored: results.filter((r) => r.status === 201).length, late: 0 });
    expect((await predict(await fan('after'), 2)).status).toBe(423);
  });

  it.each([
    [{ innings: 1, over: 1, bucket: '7-9' }], [{ innings: 3, over: 1, bucket: '0-5' }], [{ innings: 1, over: 0, bucket: '0-5' }],
    [{ innings: 1, over: 4, bucket: '0-5' }], [{ over: 1, bucket: '0-5' }], [{}],
  ])('rejects %o with 400', async (body) => {
    expect((await post('predictions', await fan('asha'), body)).status).toBe(400);
  });

  it('reports the open window', async () => {
    const window = async () => (await request(app).get('/api/matches/demo/predictions/window')).body.window;
    expect(await window()).toMatchObject({ status: 'open', gameNo: 1, innings: 1, over: 1 });
    await bowler()(1);
    expect(await window()).toMatchObject({ status: 'open', gameNo: 1, innings: 1, over: 2 });
  });
});

describe('scoring and leaderboard', () => {
  it('scores extras too, awards 10/3/0 once, and ranks with ties', async () => {
    const [exact, near, far, near2] = [await fan('exact'), await fan('near'), await fan('far'), await fan('near2')];
    await predict(exact, 1, '11+');
    await predict(near, 1, '6-10');
    await predict(far, 1, '0-5');
    await predict(near2, 1, '6-10');
    const bowl = bowler();
    // 4+4+1 off the bat plus a wide and a bye = 11 runs
    await bowl(4, 4, { extraType: 'wide', extras: 1 }, 1, { extraType: 'bye', extras: 1 }, 0);
    expect(await scoreFinishedOvers(pool, 'demo')).toEqual([]); // 5 legal balls: not finished
    await bowl(0);
    expect(await scoreFinishedOvers(pool, 'demo')).toEqual([{ gameNo: 1, innings: 1, over: 1, runs: 11, bucket: '11+', predictions: 4 }]);
    expect(await scoreFinishedOvers(pool, 'demo')).toEqual([]); // idempotent

    const res = await request(app).get('/api/matches/demo/leaderboard');
    expect(res.status).toBe(200);
    expect(res.body.leaderboard.map((r) => [r.rank, r.name, r.points, r.correct, r.predictions])).toEqual([
      [1, 'exact', 10, 1, 1], [2, 'near', 3, 0, 1], [2, 'near2', 3, 0, 1], [4, 'far', 0, 0, 1],
    ]);
    expect(res.body.leaderboard[0].userId).toBe(exact.id);

    const mine = await request(app).get('/api/matches/demo/predictions/me').set('Authorization', `Bearer ${near.token}`);
    expect(mine.body.predictions).toMatchObject([{ over: 1, status: 'scored', actualRuns: 11, actualBucket: '11+', points: 3 }]);
  });

  it('scores an over cut short by the innings ending, and voids overs never bowled', async () => {
    const asha = await fan('asha');
    await predict(asha, 2, '0-5');
    await predict(asha, 3, '0-5');
    const out = { isWicket: true, wicketKind: 'bowled' };
    await bowler()(...Array(10).fill(out)); // all out after 1.4 overs
    expect((await getMatchRow(pool, 'demo')).status).toBe('innings_break');
    await scoreFinishedOvers(pool, 'demo');
    const mine = await request(app).get('/api/matches/demo/predictions/me').set('Authorization', `Bearer ${asha.token}`);
    expect(mine.body.predictions.map((p) => [p.over, p.status, p.points])).toEqual([[2, 'scored', 10], [3, 'void', null]]);
    expect((await predict(asha, 1, '0-5', 2)).status).toBe(201);
    expect((await predict(asha, 3, '0-5', 1)).status).toBe(423);
  });
});

describe('chat', () => {
  it('requires a login and stores, broadcasts and lists messages', async () => {
    expect((await post('chat', null, { text: 'hi' })).status).toBe(401);
    const asha = await fan('asha');
    const res = await post('chat', asha, { text: '  What a shot!  ' });
    expect(res.status).toBe(201);
    expect(res.body.message).toMatchObject({ text: 'What a shot!', name: 'asha', userId: asha.id, matchId: 'demo' });
    expect(published).toEqual([{ type: 'chat', ...res.body.message }]);
    await post('chat', asha, { text: 'second' });
    const list = await request(app).get('/api/matches/demo/chat?limit=50');
    expect(list.body.messages.map((m) => m.text)).toEqual(['What a shot!', 'second']);
    expect((await request(app).get('/api/matches/demo/chat?limit=1')).body.messages.map((m) => m.text)).toEqual(['second']);
  });

  it('answers 429 with Retry-After on the 6th message in 10 s, per fan', async () => {
    const [asha, ravi] = [await fan('asha'), await fan('ravi')];
    const statuses = (await Promise.all(Array.from({ length: 6 }, (_, i) => post('chat', asha, { text: `msg ${i}` }))));
    expect(statuses.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 429]);
    const limited = await post('chat', asha, { text: 'again' });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers['retry-after'])).toBeGreaterThanOrEqual(1);
    expect((await post('chat', ravi, { text: 'hello' })).status).toBe(201);
    expect(published).toHaveLength(6);
  });

  it('blocks abusive text with 422 and a reason, without storing or sending it', async () => {
    const res = await post('chat', await fan('asha'), { text: 'f.u.c.k this umpire' });
    expect(res.status).toBe(422);
    expect(res.body).toMatchObject({ error: expect.any(String), reason: expect.any(String) });
    expect(published).toEqual([]);
    expect((await request(app).get('/api/matches/demo/chat')).body.messages).toEqual([]);
  });

  it('validates length: 1 to 280 characters after trimming', async () => {
    const asha = await fan('asha');
    expect((await post('chat', asha, { text: '   ' })).status).toBe(400);
    expect((await post('chat', asha, { text: 'x'.repeat(281) })).status).toBe(400);
    expect((await post('chat', asha, {})).status).toBe(400);
    expect((await post('chat', asha, { text: '🔥'.repeat(280) })).status).toBe(201);
    expect((await post('chat', asha, { text: 'nul\u0000byte' })).body.message.text).toBe('nulbyte');
  });
});

describe('GET /api/metrics', () => {
  it('is for admins only', async () => {
    const get = (token) => request(app).get('/api/metrics').set('Authorization', `Bearer ${token}`);
    expect((await request(app).get('/api/metrics')).status).toBe(401);
    expect((await get((await fan('asha')).token)).status).toBe(403);
    await upsertAdmin(pool, { email: 'admin@example.com', password: 'admin-pass-123' });
    const login = await request(app).post('/api/auth/login').send({ email: 'admin@example.com', password: 'admin-pass-123' });
    expect((await get(login.body.token)).body).toEqual({ realtime: { totalClients: 0 } });
  });
});
