/** Pure rules: prediction buckets and points, open overs, rate limiter, moderation, compact scorecard. */
import { describe, expect, it } from 'vitest';
import { bucketFor, isOverOpen, nextOpenOver, pointsFor, predictionPosition } from '../src/services/predictionRules.js';
import { createMemoryRateLimiter } from '../src/services/rateLimiter.js';
import { createModerator } from '../src/services/moderation.js';
import { compactScorecard, computeScorecard } from '../src/services/scorecard.js';
import { engineToApi, playRandomGame } from './helpers.js';

describe('prediction scoring', () => {
  it.each([[0, '0-5'], [5, '0-5'], [6, '6-10'], [10, '6-10'], [11, '11+'], [36, '11+']])('%i runs is bucket %s', (runs, bucket) => {
    expect(bucketFor(runs)).toBe(bucket);
  });

  it.each([
    ['0-5', '0-5', 10], ['0-5', '6-10', 3], ['0-5', '11+', 0],
    ['6-10', '0-5', 3], ['6-10', '6-10', 10], ['6-10', '11+', 3],
    ['11+', '0-5', 0], ['11+', '6-10', 3], ['11+', '11+', 10],
  ])('predicted %s, actual %s -> %i points', (predicted, actual, points) => {
    expect(pointsFor(predicted, actual)).toBe(points);
  });
});

describe('which overs are open', () => {
  const live = (over, innings = 1) => predictionPosition({ status: 'live', game_no: 3, current_innings: innings }, { innings, over_no: over });

  it('closes an over at its first ball and keeps later ones open', () => {
    expect(isOverOpen(live(4), 1, 3)).toBe(false);
    expect(isOverOpen(live(4), 1, 4)).toBe(false);
    expect(isOverOpen(live(4), 1, 5)).toBe(true);
    expect(isOverOpen(live(4), 2, 1)).toBe(true);
    expect(isOverOpen(live(1, 2), 1, 20)).toBe(false);
  });

  it('moves the next open over across innings and games', () => {
    expect(nextOpenOver(live(4), 20)).toEqual({ gameNo: 3, innings: 1, over: 5 });
    expect(nextOpenOver(live(20), 20)).toEqual({ gameNo: 3, innings: 2, over: 1 });
    expect(nextOpenOver(live(20, 2), 20)).toBeNull();
    const done = predictionPosition({ status: 'completed', game_no: 3, current_innings: 2 }, { innings: 2, over_no: 20 });
    expect(nextOpenOver(done, 20)).toEqual({ gameNo: 4, innings: 1, over: 1 });
  });
});

describe('rate limiter', () => {
  it('allows 5 hits per sliding 10 s and says when to retry', async () => {
    let t = 0;
    const limiter = createMemoryRateLimiter({ limit: 5, windowMs: 10_000, now: () => t });
    for (let i = 0; i < 5; i += 1) {
      t = i * 1000;
      expect((await limiter.hit('a')).allowed).toBe(true);
    }
    t = 9000;
    expect(await limiter.hit('a')).toEqual({ allowed: false, retryAfterMs: 1000 });
    expect((await limiter.hit('b')).allowed).toBe(true);
    t = 10_000; // the first hit leaves the window, only one slot opens
    expect((await limiter.hit('a')).allowed).toBe(true);
    expect((await limiter.hit('a')).allowed).toBe(false);
  });
});

describe('moderation blocklist', () => {
  const { moderate } = createModerator();

  it.each([
    'fuck off', 'FUCKING idiot', 'f.u.c.k you', 'f u c k', 'fuuuuck', 'f**k this', 'sh1t bowling', '$hit', '@sshole', 'b!tch',
    'you\u200b fu\u200bck', 'fück', 'fu\u0441k', 'total bullshit', 'tu chutiya hai', 'MADARCHOD', 'kill yourself', 'kys', 'I will kill you',
  ])('blocks %j', async (text) => {
    const verdict = await moderate(text);
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBeTruthy();
  });

  it.each([
    'What a shot!!! 6 6 6', 'Class batting from the Hawks', 'Scunthorpe fans say hi', 'He assists the bowler, great cocktail party',
    'score was 455', 'kohli 45* not out', 'I will kill for a ticket', 'They need 11+ here', 'Niger plays cricket too', '*wicket*',
    'shiitake for lunch', 'शानदार छक्का', '🔥🔥🔥', 'This over is a killer', 'a b c d e',
  ])('allows %j', async (text) => {
    expect(await moderate(text)).toEqual({ allowed: true });
  });

  it('stops at the first checker that blocks, so an AI checker can be added behind the list', async () => {
    const calls = [];
    const block = async () => ({ allowed: false, reason: 'ai' });
    const pass = async () => { calls.push('first'); return { allowed: true }; };
    expect((await createModerator({ checkers: [pass, block] }).moderate('x')).reason).toBe('ai');
    expect(calls).toEqual(['first']);
  });
});

describe('compactScorecard', () => {
  it('equals the full scorecard after every ball of random games', () => {
    for (let seed = 1; seed <= 12; seed += 1) {
      const oversPerInnings = seed % 3 === 0 ? 5 : seed % 3;
      const balls = playRandomGame({ seed, oversPerInnings }).balls.map((b, i) => engineToApi(b, i + 1));
      const target = balls.filter((b) => b.innings === 1).at(-1).totalRuns + 1;
      balls.forEach((ball, i) => {
        const full = computeScorecard(balls.slice(0, i + 1), { oversPerInnings, gameNo: 1 });
        const { target: t, runsNeeded, ballsLeft, requiredRunRate, result, status } = full;
        expect(compactScorecard(ball, { oversPerInnings, target: ball.innings === 2 ? target : null })).toMatchObject({
          target: t, runsNeeded, ballsLeft, requiredRunRate, result, status, ...full.summary,
        });
      });
    }
  });
});
