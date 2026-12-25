/** Two real server processes behind one database and one Redis: fan-out, shared limits, takeover. */
import { spawn } from 'node:child_process';
import net from 'node:net';
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeRedis } from './fakeRedis.js';
import { resetDb, testPool } from './helpers.js';

let pool;
let redis;
const servers = [];
const sockets = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what, timeout = 20_000) {
  const start = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - start > timeout) throw new Error(`timed out waiting for ${what}`);
    await sleep(25);
  }
}
const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

async function startServer() {
  const port = await freePort();
  const child = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env, PORT: String(port), REDIS_URL: process.env.TEST_REDIS_URL || redis.url, SIM_OVERS_PER_INNINGS: '2', SIM_MS_PER_BALL: '100',
      LOG_LEVEL: 'info', LLM_PROVIDERS: 'groq', GROQ_API_KEY: '', ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'admin-pass-123', WEBSITE_DIR: 'none',
    },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const server = { port, child, log: '', base: `http://127.0.0.1:${port}`, get leader() { return this.log.includes('simulator is the leader'); } };
  child.stdout.on('data', (d) => { server.log += d; });
  servers.push(server);
  await waitFor(() => server.log.includes('listening'), `server ${port}: ${server.log.slice(-500)}`);
  return server;
}
function watch(server, since) {
  const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?matchId=demo&since=${since}`);
  const c = { ws, messages: [], seqs: () => c.messages.filter((m) => m.type === 'ball').map((m) => m.seq) };
  ws.on('message', (d) => c.messages.push({ at: Date.now(), ...JSON.parse(d.toString()) }));
  ws.on('error', () => {});
  sockets.push(ws);
  return c;
}
const contiguous = (seqs, from) => expect(seqs).toEqual(seqs.map((_, i) => from + i));
const post = async (server, path, body, token) => {
  const res = await fetch(`${server.base}/api/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
};

let a;
let b;
beforeAll(async () => {
  pool = testPool();
  await resetDb(pool, { oversPerInnings: 2, msPerBall: 100 });
  if (!process.env.TEST_REDIS_URL) redis = await startFakeRedis();
  a = await startServer();
  await waitFor(() => a.leader, 'a leader');
  b = await startServer();
});
afterAll(async () => {
  sockets.forEach((s) => s.terminate());
  servers.forEach((s) => s.child.kill('SIGKILL'));
  await sleep(200);
  await redis?.close();
  await pool.end();
});

describe('two instances', () => {
  it('a fan on instance B gets the balls bowled on A, in order and within a second', async () => {
    const [onA, onB] = [watch(a, 0), watch(b, 0)];
    await waitFor(() => onA.seqs().length >= 40 && onB.seqs().length >= 40, 'balls on both');
    expect(a.leader && !b.leader).toBe(true);
    contiguous(onA.seqs(), 1);
    contiguous(onB.seqs(), 1);
    const live = onB.messages.filter((m) => m.type === 'ball' && m.storedAt);
    expect(live.length).toBeGreaterThan(10);
    expect(Math.max(...live.map((m) => m.at - Date.parse(m.storedAt)))).toBeLessThan(1000);
    for (const type of ['commentary', 'prediction_window', 'leaderboard']) expect(onB.messages.some((m) => m.type === type)).toBe(true);
  });

  it('shares chat and its rate limit', async () => {
    const { body: { token } } = await post(a, 'auth/signup', { email: 'fan@example.com', password: 'cricket123', name: 'Asha' });
    const [onA, onB] = [watch(a, 0), watch(b, 0)];
    await waitFor(() => onA.seqs().length && onB.seqs().length, 'connections');
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await post(i % 2 ? b : a, 'matches/demo/chat', { text: `msg ${i}` }, token)).status);
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429]);
    for (const c of [onA, onB]) await waitFor(() => c.messages.filter((m) => m.type === 'chat').length === 5, 'chat everywhere', 3000);
  });

  it('reports one leader and a connected Redis to admins', async () => {
    const { body: { token } } = await post(b, 'auth/login', { email: 'admin@example.com', password: 'admin-pass-123' });
    const metrics = async (s) => (await (await fetch(`${s.base}/api/metrics`, { headers: { authorization: `Bearer ${token}` } })).json()).realtime;
    expect(await metrics(a)).toMatchObject({ simulatorLeader: true, redis: 'ready' });
    expect(await metrics(b)).toMatchObject({ simulatorLeader: false, redis: 'ready' });
  });

  it('when the bowling instance is killed, B takes over within 3 s and its fans miss nothing', async () => {
    const [onA, onB] = [watch(a, 0), watch(b, 0)];
    await waitFor(() => onA.seqs().length > 20 && onB.seqs().length > 20, 'both watching');
    const killedAt = Date.now();
    a.child.kill('SIGKILL');
    await waitFor(() => b.leader, 'takeover', 10_000);
    const last = onA.seqs().at(-1);
    const moved = watch(b, last); // the fan of A reconnects to B with the last seq seen
    await waitFor(() => moved.seqs().length > 15, 'balls after takeover');
    contiguous([...onA.seqs(), ...moved.seqs()], 1);
    contiguous(onB.seqs(), 1);
    const first = onB.messages.find((m) => m.type === 'ball' && m.at > killedAt + 50 && m.seq > last);
    expect(first.at - killedAt).toBeLessThan(3000);
  });
});

describe('without Redis messages', () => {
  it('the watchdog still brings fans the balls from Postgres', async () => {
    const onB = watch(b, 0);
    await waitFor(() => onB.seqs().length > 5, 'balls');
    const { body: { token } } = await post(b, 'auth/login', { email: 'admin@example.com', password: 'admin-pass-123' });
    await post(b, 'matches/demo/simulate', { action: 'pause' }, token);
    await sleep(400);
    const last = onB.seqs().at(-1);
    await pool.query(`INSERT INTO balls SELECT (jsonb_populate_record(b, jsonb_build_object('seq', b.seq + 1))).* FROM balls b WHERE b.seq = $1`, [last]);
    await pool.query('UPDATE matches SET last_seq = last_seq + 1');
    await waitFor(() => onB.seqs().at(-1) === last + 1, 'the unannounced ball', 8000);
    contiguous(onB.seqs(), 1);
  });
});
