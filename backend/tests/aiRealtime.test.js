/** Commentary and summaries on the live feed, with a hanging and with a working (mocked) LLM. */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CommentaryService } from '../src/ai/commentary.js';
import { SummaryService } from '../src/ai/inningsSummary.js';
import { createBus } from '../src/events/bus.js';
import { logger } from '../src/logger.js';
import { createBroadcaster } from '../src/realtime/broadcaster.js';
import { MatchEvents } from '../src/realtime/matchEvents.js';
import { MatchSimulator } from '../src/sim/simulator.js';
import { mulberry32 } from '../src/sim/rng.js';
import { hang, mockLlm, noLlm } from './aiHelpers.js';
import { resetDb, testPool } from './helpers.js';

let pool;
let running;
beforeAll(() => { pool = testPool(); });
afterAll(() => pool.end());
beforeEach(() => resetDb(pool, { oversPerInnings: 2, msPerBall: 40 }));
afterEach(async () => {
  if (!running) return;
  await running.sim.stop();
  await Promise.all([running.events.stop(), running.commentary.stop()]);
  running = null;
});

function start(llm, hasViewers = () => true) {
  const [bus, broadcaster, messages] = [createBus(), createBroadcaster(), []];
  broadcaster.subscribe((_id, m) => messages.push({ at: Date.now(), ...m }));
  const events = new MatchEvents({ db: pool, bus, broadcaster, logger, summaries: new SummaryService({ db: pool, llm, logger }) });
  const commentary = new CommentaryService({ db: pool, bus, broadcaster, llm, logger, hasViewers });
  events.start();
  commentary.start();
  const sim = new MatchSimulator({ pool, bus, logger, matchId: 'demo', oversPerInnings: 2, rng: mulberry32(5), lockRetryMs: 50 });
  sim.start();
  running = { sim, events, commentary, messages, of: (type) => messages.filter((m) => m.type === type) };
  return running;
}
async function waitFor(fn, what, timeout = 15_000) {
  const startAt = Date.now();
  while (!(await fn())) {
    if (Date.now() - startAt > timeout) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe('commentary on the live feed', () => {
  it('never slows the balls down when the LLM hangs: every ball has a line at once', async () => {
    const r = start(mockLlm(hang)); // the 9 s commentary timeout never even fires during this test
    await waitFor(() => r.of('ball').length >= 30, '30 balls');
    await r.sim.stop();
    await waitFor(() => r.of('commentary').length === r.of('ball').length, 'commentary');
    const balls = r.of('ball');
    for (const b of balls) expect(b.at - Date.parse(b.storedAt)).toBeLessThan(300);
    const gaps = balls.slice(1).map((b, i) => b.at - balls[i].at);
    expect(gaps.toSorted((a, b) => a - b)[Math.floor(gaps.length / 2)]).toBeLessThan(120);
    expect(r.of('commentary').map((c) => c.seq)).toEqual(balls.map((b) => b.seq));
    expect(r.messages.findIndex((m) => m.type === 'ball' && m.seq === 5)).toBeLessThan(r.messages.findIndex((m) => m.type === 'commentary' && m.seq === 5));
    const { rows } = await pool.query("SELECT count(*)::int AS n FROM balls WHERE commentary IS NULL OR commentary_source <> 'template'");
    expect(rows[0].n).toBe(0);
  });

  it('rewrites an over in one call, stores good lines and drops false ones', async () => {
    const llm = mockLlm(({ user }) => (user.balls
      ? { lines: user.balls.map((b, i) => ({ seq: b.seq, text: i === 0 ? `${b.batter} smashes 77 runs!` : `${b.bowler} to ${b.batter}, here we go${/wicket/.test(b.happened) ? ', wicket' : ''}.` })) }
      : 'x'));
    const r = start(llm);
    await waitFor(() => r.of('commentary').some((m) => m.source === 'ai'), 'AI lines');
    await r.sim.stop();
    await r.commentary.stop();
    const calls = llm.mockCalls.filter((c) => c.user.balls);
    expect(calls[0].user.balls.length).toBeGreaterThanOrEqual(6);
    const bad = calls[0].user.balls[0].seq;
    const rows = (await pool.query('SELECT seq, commentary, commentary_source FROM balls ORDER BY seq')).rows;
    expect(rows.find((x) => x.seq === bad).commentary_source).toBe('template');
    expect(rows.find((x) => x.seq === bad + 1)).toMatchObject({ commentary_source: 'ai', commentary: expect.stringContaining('here we go') });
    expect(rows.some((x) => /77/.test(x.commentary))).toBe(false);
  });

  it('does not call the LLM when nobody is watching', async () => {
    const llm = mockLlm(() => ({ lines: [] }));
    const r = start(llm, () => false);
    await waitFor(() => r.of('ball').length >= 8, 'an over');
    await r.sim.stop();
    expect(llm.mockCalls.filter((c) => c.user.balls)).toHaveLength(0);
  });

  it('sends innings_end with 3 highlights, before match_end', async () => {
    const r = start(noLlm());
    await waitFor(() => r.of('match_end').length, 'match end');
    const [first, second] = r.of('innings_end');
    for (const m of [first, second]) {
      expect(m.highlights).toHaveLength(3);
      expect(m.summary).toMatch(new RegExp(`${m.runs}/${m.wickets}`));
    }
    expect(first).toMatchObject({ innings: 1, target: expect.any(Number) });
    expect(r.messages.indexOf(second)).toBeLessThan(r.messages.indexOf(r.of('match_end')[0]));
  });
});
