/** The live simulator against a real Postgres: cadence, seq order, looping, restart, pause, reset, one leader. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { MatchSimulator } from '../src/sim/simulator.js';
import { mulberry32 } from '../src/sim/rng.js';
import { resetDb, testPool } from './helpers.js';

let pool;
const sims = [];

beforeAll(() => {
  pool = testPool();
});
afterAll(async () => {
  await Promise.all(sims.map((s) => s.stop()));
  await pool.end();
});
beforeEach(async () => {
  await Promise.all(sims.splice(0).map((s) => s.stop()));
  await resetDb(pool, { oversPerInnings: 1, msPerBall: 15 });
});

function makeSim(bus = createBus(), seed = 3, lockRetryMs = 50) {
  const sim = new MatchSimulator({ pool, bus, logger, matchId: 'demo', oversPerInnings: 1, rng: mulberry32(seed), lockRetryMs });
  sims.push(sim);
  return sim;
}

const lastSeq = async () => (await pool.query("SELECT last_seq FROM matches WHERE id = 'demo'")).rows[0].last_seq;
async function waitFor(fn, timeout = 20_000) {
  const start = Date.now();
  for (;;) {
    if (await fn()) return;
    if (Date.now() - start > timeout) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('MatchSimulator', () => {
  it('bowls continuously, loops through games and keeps seq strictly increasing', async () => {
    const bus = createBus();
    const events = [];
    for (const name of ['ball', 'game_start', 'innings_end', 'match_end']) bus.on(name, (e) => events.push([name, e]));
    const sim = makeSim(bus);
    sim.start();
    await waitFor(async () => (await pool.query("SELECT game_no FROM matches WHERE id='demo'")).rows[0].game_no >= 3);
    await sim.stop();

    const { rows } = await pool.query("SELECT seq, game_no, innings FROM balls WHERE match_id = 'demo' ORDER BY seq");
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
    expect(await lastSeq()).toBe(rows.length);
    // games never go backwards; within a game innings 1 comes before innings 2
    for (let i = 1; i < rows.length; i += 1) {
      expect(rows[i].game_no).toBeGreaterThanOrEqual(rows[i - 1].game_no);
      if (rows[i].game_no === rows[i - 1].game_no) expect(rows[i].innings).toBeGreaterThanOrEqual(rows[i - 1].innings);
    }
    const ballEvents = events.filter(([n]) => n === 'ball').map(([, e]) => e.ball.seq);
    expect(ballEvents).toEqual(rows.map((r) => r.seq));
    expect(events.filter(([n]) => n === 'match_end').length).toBeGreaterThanOrEqual(2);
    expect(events.filter(([n]) => n === 'game_start').length).toBeGreaterThanOrEqual(3);
  });

  it('resumes after a restart without resetting or repeating seq', async () => {
    const first = makeSim(createBus(), 5);
    first.start();
    await waitFor(async () => (await lastSeq()) >= 7);
    await first.stop();
    const stoppedAt = await lastSeq();

    const second = makeSim(createBus(), 9);
    second.start();
    await waitFor(async () => (await lastSeq()) >= stoppedAt + 10);
    await second.stop();

    const { rows } = await pool.query("SELECT seq FROM balls WHERE match_id = 'demo' ORDER BY seq");
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
  });

  it('only one simulator leads; the other takes over when it stops', async () => {
    const a = makeSim(createBus(), 1);
    const b = makeSim(createBus(), 2);
    a.start();
    await waitFor(() => a.isLeader);
    b.start();
    await waitFor(async () => (await lastSeq()) >= 5);
    expect(a.isLeader).toBe(true);
    expect(b.isLeader).toBe(false);

    await a.stop();
    await waitFor(() => b.isLeader);
    const handover = await lastSeq();
    await waitFor(async () => (await lastSeq()) >= handover + 5);
    await b.stop();

    const { rows } = await pool.query("SELECT seq FROM balls WHERE match_id = 'demo' ORDER BY seq");
    expect(rows.map((r) => r.seq)).toEqual(Array.from({ length: rows.length }, (_, i) => i + 1));
  });

  it('obeys pause, resume and reset from the match row', async () => {
    const sim = makeSim();
    sim.start();
    await waitFor(async () => (await lastSeq()) >= 3);

    await pool.query("UPDATE matches SET sim_state = 'paused' WHERE id = 'demo'");
    await new Promise((r) => setTimeout(r, 100));
    const pausedAt = await lastSeq();
    await new Promise((r) => setTimeout(r, 200));
    expect(await lastSeq()).toBe(pausedAt);

    const gameBefore = (await pool.query("SELECT game_no FROM matches WHERE id='demo'")).rows[0].game_no;
    await pool.query("UPDATE matches SET sim_state = 'running', reset_token = reset_token + 1 WHERE id = 'demo'");
    await waitFor(async () => (await lastSeq()) > pausedAt);
    await sim.stop();

    const { rows: [next] } = await pool.query("SELECT game_no, seq FROM balls WHERE match_id='demo' AND seq = $1", [pausedAt + 1]);
    expect(next.game_no).toBe(gameBefore + 1);
  });

  it('keeps the cadence at the configured speed', async () => {
    await pool.query("UPDATE matches SET ms_per_ball = 100 WHERE id = 'demo'");
    const sim = makeSim();
    sim.start();
    await waitFor(async () => (await lastSeq()) >= 12);
    await sim.stop();
    const { rows } = await pool.query("SELECT created_at FROM balls WHERE match_id='demo' ORDER BY seq");
    const gaps = rows.slice(2).map((r, i) => r.created_at - rows[i + 1].created_at);
    expect(Math.max(...gaps)).toBeLessThan(400);
  });
});
