/** The WebSocket hub on a real HTTP server, with the real simulator bowling fast. */
import http from 'node:http';
import WebSocket from 'ws';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { createBroadcaster } from '../src/realtime/broadcaster.js';
import { RealtimeHub } from '../src/realtime/hub.js';
import { MatchEvents } from '../src/realtime/matchEvents.js';
import { SummaryService } from '../src/ai/inningsSummary.js';
import { LlmService } from '../src/llm/llmService.js';
import { MatchSimulator } from '../src/sim/simulator.js';
import { mulberry32 } from '../src/sim/rng.js';
import { insertDemoBalls, resetDb, testPool } from './helpers.js';

let pool;
let env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what = 'condition', timeout = 20_000) {
  const start = Date.now();
  while (!(await fn())) {
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

beforeAll(() => { pool = testPool(); });
afterAll(() => pool.end());
beforeEach(() => resetDb(pool, { oversPerInnings: 2, msPerBall: 20 }));
afterEach(async () => {
  if (!env) return;
  await env.sim.stop();
  await env.events.stop();
  await env.hub.close();
  await new Promise((r) => env.server.close(r));
  env = null;
});

async function boot({ simulate = true, hubOptions = {} } = {}) {
  const bus = createBus();
  const broadcaster = createBroadcaster();
  const hub = new RealtimeHub({ db: pool, broadcaster, logger, ...hubOptions });
  const summaries = new SummaryService({ db: pool, logger, llm: new LlmService({ providers: [], logger }) });
  const events = new MatchEvents({ db: pool, bus, broadcaster, logger, summaries });
  events.start();
  const app = createApp({ db: pool, bus, logger, broadcaster, getMetrics: () => hub.getMetrics() });
  const server = http.createServer(app);
  hub.attach(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const sim = new MatchSimulator({ pool, bus, logger, matchId: 'demo', oversPerInnings: 2, rng: mulberry32(11), lockRetryMs: 50 });
  env = { bus, broadcaster, hub, events, server, sim, base: `127.0.0.1:${server.address().port}` };
  if (simulate) sim.start();
  return env;
}

function connect(query = 'matchId=demo') {
  const ws = new WebSocket(`ws://${env.base}/ws?${query}`);
  const c = { ws, messages: [], of: (type) => c.messages.filter((m) => m.type === type), seqs: () => c.of('ball').map((m) => m.seq) };
  ws.on('message', (d) => c.messages.push(JSON.parse(d.toString())));
  c.failed = new Promise((resolve) => {
    ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode); ws.terminate(); });
    ws.on('error', () => {});
  });
  c.closed = new Promise((resolve) => { ws.on('close', (code) => resolve(code)); });
  return c;
}
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const expectContiguous = (seqs, from) => expect(seqs).toEqual(range(from, from + seqs.length - 1));

describe('fan-out', () => {
  it('gives 50 clients every ball, in order, within a second', async () => {
    await boot();
    const clients = Array.from({ length: 50 }, () => connect('matchId=demo&since=0'));
    await waitFor(() => clients.every((c) => c.seqs().length >= 40), '40 balls each');
    for (const c of clients) expectContiguous(c.seqs(), 1);
    const { fanout, clients: rooms } = env.hub.getMetrics();
    expect(rooms).toEqual({ demo: 50 });
    expect(fanout.balls).toBeGreaterThan(0);
    expect(fanout.maxMs).toBeLessThan(1000);
    expect(clients[0].of('ball')[0]).toMatchObject({ seq: 1, over: 1, scorecard: { innings: 1, runs: expect.any(Number), overs: expect.any(String) } });
  });
});

describe('fans joining together', () => {
  it.each([['with a since', '&since=3', 'ball'], ['without', '', 'snapshot']])('%s share the database reads', async (_name, since, type) => {
    await insertDemoBalls(pool, 8, { oversPerInnings: 2 });
    await boot({ simulate: false });
    const query = vi.spyOn(pool, 'query');
    const clients = Array.from({ length: 50 }, () => connect(`matchId=demo${since}`));
    await waitFor(() => clients.every((c) => c.of(type).length && (type === 'snapshot' || c.of('leaderboard').length)), 'everyone served');
    const reads = query.mock.calls.length;
    query.mockRestore();
    if (since) for (const c of clients) expect(c.seqs()).toEqual([4, 5, 6, 7, 8]);
    else for (const c of clients) expect(c.of('snapshot')[0].seq).toBe(8);
    expect(reads).toBeLessThan(20); // was about 6 for each of the 50
  });

  it('never serves a read from before the latest ball', async () => {
    await insertDemoBalls(pool, 8, { oversPerInnings: 2 });
    await boot({ simulate: false });
    const first = connect('matchId=demo&since=3');
    await waitFor(() => first.of('leaderboard').length);
    await insertDemoBalls(pool, 1, { oversPerInnings: 2 });
    env.broadcaster.publish('demo', { type: 'ball', seq: 9, storedAt: new Date().toISOString() });
    const second = connect('matchId=demo&since=3');
    const third = connect();
    await waitFor(() => second.of('leaderboard').length && third.of('snapshot').length);
    expect(second.seqs()).toEqual([4, 5, 6, 7, 8, 9]);
    expect(third.of('snapshot')[0].seq).toBe(9);
  });
});

describe('replay', () => {
  it('has no gaps or duplicates for clients joining at any moment of a fast match', async () => {
    await insertDemoBalls(pool, 8, { oversPerInnings: 2 });
    await pool.query("UPDATE matches SET ms_per_ball = 10 WHERE id = 'demo'");
    await boot();
    const clients = [];
    for (let i = 0; i < 60; i += 1) {
      const since = i % 9;
      clients.push({ since, c: connect(`matchId=demo&since=${since}`) });
      await sleep(7);
    }
    const goal = clients[0].c.seqs().at(-1) + 25;
    await waitFor(() => clients.every(({ c }) => c.seqs().at(-1) >= goal), 'all clients live');
    for (const { since, c } of clients) expectContiguous(c.seqs(), since + 1);
  });

  it('a client that drops and reconnects misses nothing', async () => {
    await boot();
    const first = connect('matchId=demo&since=0');
    await waitFor(() => first.seqs().length >= 10);
    first.ws.terminate();
    await first.closed;
    const seen = first.seqs();
    await sleep(600);
    const second = connect(`matchId=demo&since=${seen.at(-1)}`);
    await waitFor(() => second.seqs().length >= 40);
    const replayed = second.of('ball').filter((b) => !b.storedAt).length;
    expect(replayed).toBeGreaterThan(5);
    expectContiguous([...seen, ...second.seqs()], 1);
  });

  it('fills a hole from the database if a live ball was never published', async () => {
    await insertDemoBalls(pool, 5);
    await boot({ simulate: false });
    const c = connect('matchId=demo&since=5');
    await waitFor(() => c.of('leaderboard').length);
    await pool.query(`INSERT INTO balls SELECT (jsonb_populate_record(b, jsonb_build_object('seq', b.seq + g))).*
                      FROM balls b, generate_series(1, 3) g WHERE b.seq = 5`);
    await pool.query("UPDATE matches SET last_seq = 8 WHERE id = 'demo'");
    env.broadcaster.publish('demo', { type: 'ball', seq: 8 }); // 6 and 7 were lost
    env.broadcaster.publish('demo', { type: 'ball', seq: 7 }); // late duplicate
    await waitFor(() => c.seqs().includes(8));
    await sleep(50);
    expect(c.seqs()).toEqual([6, 7, 8]);
    expect(env.hub.getMetrics().gapBackfills).toBe(1);
  });

  it('sends a snapshot without since, then live balls from the next seq', async () => {
    await insertDemoBalls(pool, 9, { oversPerInnings: 2 });
    await boot();
    const c = connect();
    await waitFor(() => c.seqs().length >= 5);
    const [snapshot] = c.of('snapshot');
    expect(snapshot.scorecard.innings.length).toBeGreaterThan(0);
    expect(snapshot.predictionWindow).toMatchObject({ matchId: 'demo' });
    expect(c.messages.indexOf(snapshot)).toBeLessThan(c.messages.findIndex((m) => m.type === 'ball'));
    expectContiguous(c.seqs(), snapshot.seq + 1);
  });

  it('falls back to a snapshot when since is ahead of the match', async () => {
    await insertDemoBalls(pool, 3);
    await boot({ simulate: false });
    const c = connect('matchId=demo&since=999');
    await waitFor(() => c.of('snapshot').length);
    expect(c.of('snapshot')[0].seq).toBe(3);
  });
});

describe('other messages', () => {
  it('announces windows, scores predictions and sends leaderboard, innings_end and match_end', async () => {
    await boot({ simulate: false });
    const signup = await fetch(`http://${env.base}/api/auth/signup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fan@example.com', password: 'cricket123', name: 'Asha' }),
    }).then((r) => r.json());
    const headers = { 'content-type': 'application/json', authorization: `Bearer ${signup.token}` };
    const placed = await fetch(`http://${env.base}/api/matches/demo/predictions`, {
      method: 'POST', headers, body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    expect(placed.status).toBe(201);

    const c = connect(`matchId=demo&token=${signup.token}`);
    await waitFor(() => c.of('snapshot').length);
    expect(c.of('hello')[0].user).toMatchObject({ name: 'Asha' });
    env.sim.start();
    await waitFor(() => c.of('match_end').length && c.of('leaderboard').some((m) => m.leaderboard[0]?.points !== undefined), 'match end');
    await env.sim.stop();
    await sleep(100);

    expect(c.of('innings_end')[0]).toMatchObject({ innings: 1, target: expect.any(Number) });
    expect(c.of('match_end')[0].result).toMatch(/won|tied/);
    const [mine] = c.of('leaderboard').at(0).leaderboard;
    expect(mine).toMatchObject({ rank: 1, name: 'Asha', predictions: 1 });
    expect([10, 3]).toContain(mine.points); // 6-10 is exact or adjacent to everything

    const windows = c.of('prediction_window').filter((w) => w.gameNo === 1).map((w) => `${w.status} ${w.innings}.${w.over}`);
    expect(windows.indexOf('locked 1.1')).toBeLessThan(windows.indexOf('open 1.2'));
    expect(windows).toEqual(expect.arrayContaining(['open 1.2', 'locked 1.2', 'open 2.1', 'locked 2.1']));
    expect(c.messages.every((m) => typeof m.type === 'string')).toBe(true);
  });

  it('delivers chat in realtime to everyone on the match', async () => {
    await boot({ simulate: false });
    const { token } = await fetch(`http://${env.base}/api/auth/signup`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fan@example.com', password: 'cricket123', name: 'Asha' }),
    }).then((r) => r.json());
    const clients = [connect(), connect('matchId=demo&since=0')];
    await waitFor(() => clients[0].of('snapshot').length && clients[1].of('leaderboard').length);
    await fetch(`http://${env.base}/api/matches/demo/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ text: 'Six!' }),
    });
    await waitFor(() => clients.every((c) => c.of('chat').length === 1), 'chat', 2000);
    expect(clients[0].of('chat')[0]).toMatchObject({ text: 'Six!', name: 'Asha' });
  });
});

describe('connections', () => {
  it('rejects bad requests before upgrading', async () => {
    await boot({ simulate: false });
    expect(await connect('matchId=nope').failed).toBe(404);
    expect(await connect('since=1').failed).toBe(400);
    expect(await connect('matchId=demo&since=-1').failed).toBe(400);
    expect(await connect('matchId=demo&since=abc').failed).toBe(400);
  });

  it('lets a fan with a bad token watch anonymously and answers pings', async () => {
    await boot({ simulate: false });
    const c = connect('matchId=demo&token=not.a.token');
    await waitFor(() => c.of('snapshot').length);
    expect(c.of('hello')[0].user).toBeNull();
    c.ws.send('not json');
    c.ws.send(JSON.stringify({ type: 'ping', t: 123 }));
    await waitFor(() => c.of('pong').length);
    expect(c.of('pong')[0].t).toBe(123);
  });

  it('terminates sockets that stop answering heartbeats and forgets closed ones', async () => {
    await boot({ simulate: false, hubOptions: { heartbeatMs: 60 } });
    const healthy = connect();
    const dead = new WebSocket(`ws://${env.base}/ws?matchId=demo`, { autoPong: false });
    dead.on('error', () => {});
    await waitFor(() => env.hub.getMetrics().totalClients === 2);
    await waitFor(() => env.hub.getMetrics().totalClients === 1, 'dead client removed', 3000);
    expect(healthy.ws.readyState).toBe(WebSocket.OPEN);
    healthy.ws.close();
    await waitFor(() => env.hub.getMetrics().totalClients === 0);
  });

  it('drops a client that stops reading without delaying the others', async () => {
    await boot({ simulate: false, hubOptions: { maxBufferedBytes: 50_000 } });
    const [good, slow] = [connect(), connect()];
    await waitFor(() => good.of('snapshot').length && slow.of('snapshot').length);
    slow.ws.pause();
    const text = 'x'.repeat(100_000);
    for (let i = 1; i <= 200; i += 1) {
      env.broadcaster.publish('demo', { type: 'ball', seq: i, text });
      await sleep(2);
    }
    await waitFor(() => good.seqs().length === 200, 'good client', 5000);
    expect(env.hub.getMetrics().slowClientsClosed).toBe(1);
    slow.ws.terminate();
  });
});
