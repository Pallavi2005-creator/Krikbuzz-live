/** Reconnecting, resuming and de-duplicating: what a fan with a bad connection depends on. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backoff } from '../src/lib/matchSocket.js';
import { MatchStore } from '../src/lib/matchStore.js';
import { FEED_LIMIT, initialState, reduce } from '../src/lib/matchState.js';
import { local, offline } from '../src/lib/storage.js';
import { computeScorecard, match, playGame, snapshotAt } from './games.js';

class FakeSocket {
  static all = [];

  readyState = 1;

  sent = [];

  constructor(url) {
    this.since = new URL(url).searchParams.get('since');
    FakeSocket.all.push(this);
  }

  send(data) { this.sent.push(JSON.parse(data)); }

  close() { this.readyState = 3; }

  say(...messages) { messages.forEach((m) => this.onmessage({ data: JSON.stringify(m) })); }

  drop() { this.readyState = 3; this.onclose(); }
}
const latest = () => FakeSocket.all.at(-1);
const hello = { type: 'hello' };
const messages = playGame({ seed: 5 });
const seqs = (state) => state.balls.map((b) => b.seq);
const settle = () => vi.advanceTimersByTimeAsync(60);

async function open(id = 'demo') {
  const store = new MatchStore(id, { WebSocketImpl: FakeSocket });
  await store.start();
  return store;
}

beforeEach(async () => {
  FakeSocket.all = [];
  await offline.clear();
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.stubGlobal('fetch', vi.fn(async (url) => ({ ok: true, status: 200, json: async () => (url.endsWith('/chat') ? { messages: [] } : url.endsWith('/summary') ? { summaries: [] } : { match }) })));
});

describe('state', () => {
  it('applies each ball once, whatever is repeated, and keeps the feed short', () => {
    let state = initialState;
    for (const m of messages.slice(0, 90)) state = reduce(reduce(state, m), m);
    state = reduce(state, messages[10]);
    expect(state.lastSeq).toBe(90);
    expect(seqs(state)).toEqual(Array.from({ length: FEED_LIMIT }, (_, i) => 90 - i));
    expect(state.scorecard).toEqual(computeScorecard(messages.slice(0, 90), { oversPerInnings: 20, gameNo: 1 }));
  });

  it('fills AI commentary into the right ball later', () => {
    const state = reduce(reduce(reduce(initialState, messages[0]), messages[1]), { type: 'commentary', seq: 1, text: 'Lovely start.', source: 'ai' });
    expect(state.balls.map((b) => b.commentary)).toEqual(['Ball 2.', 'Lovely start.']);
  });

  it('merges chat history with live messages and never repeats one', () => {
    let state = reduce(initialState, { type: 'chat', id: 3, text: 'c' });
    state = reduce(state, { type: 'chat_history', messages: [{ id: 1, text: 'a' }, { id: 3, text: 'c' }] });
    expect(state.chat.map((m) => m.id)).toEqual([1, 3]);
  });
});

describe('connection', () => {
  it('backs off exponentially with jitter, up to 15 s', () => {
    expect([0, 1, 2, 3].map((n) => backoff(n, () => 1))).toEqual([500, 1000, 2000, 4000]);
    expect(backoff(20, () => 1)).toBe(15_000);
    expect(backoff(3, () => 0)).toBe(2000);
  });

  it('starts with a snapshot, then resumes from the last seq after a drop', async () => {
    const store = await open();
    expect(latest().since).toBeNull();
    latest().say(hello, snapshotAt(messages, 30), messages[30], messages[31]);
    await settle();
    expect(store.getState()).toMatchObject({ status: 'live', lastSeq: 32 });
    expect(local.get('kb:lastSeq:demo')).toBe(32);

    latest().drop();
    expect(store.getState().status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(600);
    expect(FakeSocket.all).toHaveLength(2);
    expect(latest().since).toBe('32');
    latest().say(hello, ...messages.slice(30, 40)); // two of these were already seen
    await settle();
    const state = store.getState();
    expect(state.status).toBe('live');
    expect(new Set(seqs(state)).size).toBe(state.balls.length);
    expect(state.scorecard).toEqual(computeScorecard(messages.slice(0, 40), { oversPerInnings: 20, gameNo: 1 }));
    store.stop();
  });

  it('keeps trying, more slowly, while the server is down', async () => {
    const store = await open();
    for (let i = 0; i < 4; i += 1) {
      latest().drop();
      await vi.advanceTimersByTimeAsync(500 * 2 ** i);
    }
    expect(FakeSocket.all).toHaveLength(5);
    store.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(5);
  });

  it('notices a connection that died silently', async () => {
    const store = await open();
    latest().say(hello);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(latest().sent[0].type).toBe('ping');
    await vi.advanceTimersByTimeAsync(11_000);
    expect(FakeSocket.all.length).toBeGreaterThan(1);
    store.stop();
  });

  it('goes offline and comes straight back with the browser', async () => {
    const store = await open();
    latest().say(hello, snapshotAt(messages, 10));
    window.dispatchEvent(new Event('offline'));
    expect(store.getState().status).toBe('offline');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeSocket.all).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    expect(latest().since).toBe('10');
    store.stop();
  });

  it('opens with the saved scorecard, then replays what was missed', async () => {
    const first = await open();
    latest().say(hello, snapshotAt(messages, 50));
    await settle();
    first.stop();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 20));
    const second = await open();
    expect(second.getState().scorecard.lastSeq).toBe(50);
    expect(latest().since).toBe('50');
    second.stop();
  });

  it('asks for a snapshot instead when the saved scorecard is old', async () => {
    const first = await open();
    latest().say(hello, snapshotAt(messages, 50));
    first.stop();
    vi.setSystemTime(Date.now() + 11 * 60_000);
    const second = await open();
    expect(second.getState().scorecard.lastSeq).toBe(50); // shown meanwhile
    expect(latest().since).toBeNull();
    second.stop();
  });

  it('ignores saved data it does not understand', async () => {
    await offline.set('match:v1:demo', { scorecard: { innings: 1 }, updatedAt: Date.now(), data: {} });
    const store = await open();
    expect(store.getState().scorecard).toBeNull();
    store.stop();
  });

  it('explains a match that does not exist and stops trying', async () => {
    fetch.mockImplementation(async () => ({ ok: false, status: 404, json: async () => ({ error: 'Match not found' }) }));
    const store = await open('nope');
    latest().drop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(store.getState().error.status).toBe(404);
    const tries = FakeSocket.all.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(FakeSocket.all).toHaveLength(tries);
  });
});
