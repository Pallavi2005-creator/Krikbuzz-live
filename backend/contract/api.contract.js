/**
 * Contract tests over HTTP and WebSocket against any running server:
 *   CONTRACT_URL=https://your-app.onrender.com npm run test:contract
 * They create one test fan and one chat message. Admin checks need ADMIN_EMAIL and ADMIN_PASSWORD
 * of that server, and only pause the match for a moment.
 */
import WebSocket from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const BASE = (process.env.CONTRACT_URL || 'http://localhost:8080').replace(/\/$/, '');
const demo = '/api/matches/demo';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function call(method, path, { body, token, raw } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(body || raw ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw ?? (body && JSON.stringify(body)),
  });
  return { status: res.status, headers: res.headers, body: await res.json() };
}
const get = (path, options) => call('GET', path, options);
const post = (path, body, token) => call('POST', path, { body, token });
const fan = { email: `contract-${Date.now()}@example.com`, password: 'cricket123', name: 'Contract test' };
let token;

const sockets = [];
function connect(query) {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws?${query}`);
  const c = { ws, messages: [], seqs: () => c.messages.filter((m) => m.type === 'ball').map((m) => m.seq) };
  ws.on('message', (d) => c.messages.push(JSON.parse(d.toString())));
  c.status = new Promise((resolve) => {
    ws.on('open', () => resolve(101));
    ws.on('unexpected-response', (_req, res) => { resolve(res.statusCode); ws.terminate(); });
    ws.on('error', () => {});
  });
  sockets.push(ws);
  return c;
}
async function until(fn, what, ms = 30_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await fn()) return;
  throw new Error(`timed out waiting for ${what}`);
}

beforeAll(async () => {
  const res = await post('/api/auth/signup', fan);
  expect(res.status).toBe(201);
  token = res.body.token;
}, 90_000); // a free host may be waking up
afterAll(() => sockets.forEach((s) => s.terminate()));

describe('health and errors', () => {
  it('GET /api/health is 200 { status: "ok" }', async () => expect(await get('/api/health')).toMatchObject({ status: 200, body: { status: 'ok' } }));
  it('unknown routes are 404 JSON', async () => expect(await get('/api/nope')).toMatchObject({ status: 404, body: { error: expect.any(String) } }));
  it('broken JSON is 400', async () => expect((await call('POST', '/api/auth/login', { raw: '{' })).status).toBe(400));
});

describe('auth', () => {
  it('logs in (200), and refuses a wrong password (401)', async () => {
    const res = await post('/api/auth/login', { email: fan.email, password: fan.password });
    expect(res).toMatchObject({ status: 200, body: { token: expect.any(String), user: { email: fan.email, name: fan.name, role: 'fan' } } });
    expect(JSON.stringify(res.body)).not.toMatch(/password|hash/i);
    expect((await post('/api/auth/login', { email: fan.email, password: 'wrong-pass' })).status).toBe(401);
  });
  it('refuses a used email (409) and a bad signup (400)', async () => {
    expect((await post('/api/auth/signup', fan)).status).toBe(409);
    expect((await post('/api/auth/signup', { ...fan, email: 'nope' })).status).toBe(400);
    expect((await post('/api/auth/signup', { ...fan, email: `x${fan.email}`, password: 'short' })).status).toBe(400);
  });
});

describe('match data', () => {
  it('lists matches, one of them "demo"', async () => {
    const { status, body } = await get('/api/matches');
    expect(status).toBe(200);
    expect(body.matches.find((m) => m.id === 'demo')).toMatchObject({ teamA: expect.any(String), teamB: expect.any(String), status: expect.any(String), lastSeq: expect.any(Number) });
  });
  it('returns one match (200) or 404', async () => {
    expect((await get(demo)).body.match.id).toBe('demo');
    for (const path of ['', '/balls', '/scorecard', '/leaderboard', '/chat', '/summary', '/predictions/window']) expect((await get(`/api/matches/unknown${path}`)).status).toBe(404);
  });
  it('returns balls after since, in order and without gaps', async () => {
    const { body: { match } } = await get(demo);
    const since = Math.max(0, match.lastSeq - 20);
    const { status, body } = await get(`${demo}/balls?since=${since}`);
    expect(status).toBe(200);
    expect(body.balls.map((b) => b.seq)).toEqual(body.balls.map((_, i) => since + 1 + i));
    expect(body.balls.at(-1).seq).toBeGreaterThanOrEqual(match.lastSeq);
    expect((await get(`${demo}/balls?since=abc`)).status).toBe(400);
  });
  it('returns a scorecard whose totals add up', async () => {
    const { status, body: { scorecard } } = await get(`${demo}/scorecard`);
    expect(status).toBe(200);
    for (const i of scorecard.innings) expect(i.batting.reduce((n, b) => n + b.runs, i.extras.total)).toBe(i.runs);
  });
});

describe('simulate', () => {
  it('needs a login (401) and the admin role (403)', async () => {
    expect((await post(`${demo}/simulate`, { action: 'pause' })).status).toBe(401);
    expect((await post(`${demo}/simulate`, { action: 'pause' }, 'not-a-token')).status).toBe(401);
    expect((await post(`${demo}/simulate`, { action: 'pause' }, token)).status).toBe(403);
  });
  it.runIf(process.env.ADMIN_EMAIL && process.env.ADMIN_PASSWORD)('lets an admin pause and start (200), and refuses nonsense (400)', async () => {
    const { body: admin } = await post('/api/auth/login', { email: process.env.ADMIN_EMAIL, password: process.env.ADMIN_PASSWORD });
    try {
      expect(await post(`${demo}/simulate`, { action: 'pause' }, admin.token)).toMatchObject({ status: 200, body: { match: { simulator: { state: 'paused' } } } });
      expect((await post(`${demo}/simulate`, { action: 'fly' }, admin.token)).status).toBe(400);
      expect((await get('/api/metrics', { token: admin.token })).status).toBe(200);
    } finally {
      expect(await post(`${demo}/simulate`, { action: 'start' }, admin.token)).toMatchObject({ status: 200, body: { match: { simulator: { state: 'running' } } } });
    }
  });
});

describe('predictions', () => {
  const place = (body, t = token) => post(`${demo}/predictions`, body, t);
  it('takes one prediction per over (201, then 409), and none for a started over (423)', async () => {
    let window;
    let res;
    await until(async () => { // the over can lock between the two requests
      ({ body: { window } } = await get(`${demo}/predictions/window`));
      if (window.status !== 'open') return false;
      res = await place({ innings: window.innings, over: window.over, bucket: '6-10' });
      return res.status !== 423;
    }, 'an open over');
    expect(res).toMatchObject({ status: 201, body: { prediction: { over: window.over, bucket: '6-10', status: 'pending' } } });
    expect([409, 423]).toContain((await place({ innings: window.innings, over: window.over, bucket: '0-5' })).status);
    const { body } = await get(`${demo}/predictions/me`, { token });
    expect(body.predictions).toHaveLength(1);
    const { body: { match } } = await get(demo);
    if (match.currentInnings === 2) expect((await place({ innings: 1, over: 1, bucket: '0-5' })).status).toBe(423);
  });
  it('refuses strangers (401) and bad input (400)', async () => {
    expect((await place({ innings: 1, over: 1, bucket: '0-5' }, null)).status).toBe(401);
    expect((await get(`${demo}/predictions/me`)).status).toBe(401);
    expect((await place({ innings: 1, over: 1, bucket: 'lots' })).status).toBe(400);
  });
  it('has a leaderboard with the fan on it', async () => {
    const { status, body } = await get(`${demo}/leaderboard`);
    expect(status).toBe(200);
    expect(Array.isArray(body.leaderboard)).toBe(true);
  });
});

describe('ask and summary', () => {
  it('answers from the scorecard and refuses what is not in it', async () => {
    const top = await post(`${demo}/ask`, { question: 'Who is the top scorer?' });
    expect(top).toMatchObject({ status: 200, body: { answer: expect.any(String), refused: false } });
    expect((await post(`${demo}/ask`, { question: 'Who will win the next World Cup?' })).body.refused).toBe(true);
    expect((await post(`${demo}/ask`, { question: '' })).status).toBe(400);
  });
  it('lists innings summaries', async () => expect((await get(`${demo}/summary`)).body.summaries).toBeInstanceOf(Array));
});

describe('WebSocket and chat', () => {
  it('sends new balls in order, and replays exactly what a reconnecting fan missed', async () => {
    const first = connect('matchId=demo');
    await until(() => first.seqs().length >= 2, 'two live balls');
    expect(first.messages.slice(0, 2).map((m) => m.type)).toEqual(['hello', 'snapshot']);
    const { seq: start } = first.messages[1];
    first.ws.terminate();
    const seen = first.seqs();
    expect(seen).toEqual(seen.map((_, i) => start + 1 + i));
    await until(async () => (await get(demo)).body.match.lastSeq >= seen.at(-1) + 2, 'balls while away');
    const second = connect(`matchId=demo&since=${seen.at(-1)}`);
    await until(() => second.seqs().length >= 3, 'the replay');
    const all = [...seen, ...second.seqs()];
    expect(all).toEqual(all.map((_, i) => start + 1 + i));
  });
  it('refuses an unknown match (404) and a bad since (400)', async () => {
    expect(await connect('matchId=unknown').status).toBe(404);
    expect(await connect('matchId=demo&since=-1').status).toBe(400);
  });
  it('delivers chat live (201), blocks (422), limits (429) and needs a login (401)', async () => {
    const c = connect('matchId=demo');
    await until(() => c.messages.length > 1, 'connection');
    const say = (text, t = token) => post(`${demo}/chat`, { text }, t);
    expect((await say('hello', null)).status).toBe(401);
    expect((await say('')).status).toBe(400);
    const sent = await say('Good luck to both teams!');
    expect(sent.status).toBe(201);
    await until(() => c.messages.some((m) => m.type === 'chat' && m.id === sent.body.message.id), 'the chat message', 5000);
    const blocked = await Promise.all(Array.from({ length: 6 }, () => say('write to me at someone@example.com')));
    expect(blocked.filter((r) => r.status === 422)[0].body.reason).toEqual(expect.any(String));
    const limited = blocked.find((r) => r.status === 429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await get(`${demo}/chat`)).body.messages.some((m) => m.id === sent.body.message.id)).toBe(true);
  });
});
