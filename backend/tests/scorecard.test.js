/** Scorecard maths on a hand-scripted 1-over-a-side match, checked ball by ball. */
import { describe, expect, it } from 'vitest';
import { applyDelivery } from '../src/sim/engine.js';
import { computeScorecard } from '../src/services/scorecard.js';
import { SQUADS, TEAM_A, TEAM_B } from '../src/sim/teams.js';
import { engineToApi, newGame } from './helpers.js';

const A = SQUADS[TEAM_A];
const B = SQUADS[TEAM_B];

const run = (runsBat) => ({ runsBat });
const wide = (extras = 1) => ({ extraType: 'wide', extras });
const noball = (runsBat = 0) => ({ extraType: 'noball', extras: 1, runsBat });
const bye = (extras = 1) => ({ extraType: 'bye', extras });
const wicket = (wicketKind, dismissedEnd = 'striker') => ({ isWicket: true, wicketKind, dismissedEnd });

function play(outcomes, oversPerInnings = 1) {
  let state = newGame({ oversPerInnings });
  const balls = [];
  for (const o of outcomes) {
    const res = applyDelivery(state, o);
    balls.push(engineToApi(res.ball, balls.length + 1));
    state = res.state;
  }
  return { balls, state };
}

// Innings 1 (Comets): 1, wd, nb+4, 4 (free hit), 1 bye, bowled, 6, 0  => 18/1 in 1.0 over
const INNINGS_1 = [run(1), wide(), noball(4), run(4), bye(1), wicket('bowled'), run(6), run(0)];
// Innings 2 (Hawks), target 19: 6, 6, 4, caught, 2, 1 => 19/1 off the last ball
const INNINGS_2 = [run(6), run(6), run(4), wicket('caught'), run(2), run(1)];

describe('computeScorecard', () => {
  it('counts runs, extras, overs (legal balls only) and run rate for innings 1', () => {
    const { balls } = play(INNINGS_1);
    const card = computeScorecard(balls, { oversPerInnings: 1 });
    const inn = card.innings[0];
    expect(inn).toMatchObject({ battingTeam: TEAM_A, runs: 18, wickets: 1, legalBalls: 6, overs: '1.0', runRate: 18, complete: true });
    expect(inn.extras).toEqual({ wides: 1, noBalls: 1, byes: 1, legByes: 0, total: 3 });
    expect(balls.filter((b) => b.legal)).toHaveLength(6);
    expect(balls[balls.length - 1]).toMatchObject({ totalRuns: 18, totalWickets: 1, legalBalls: 6 });
  });

  it('builds the batting card: no-balls are faced, wides are not, strike rotates', () => {
    const { balls } = play(INNINGS_1);
    const bat = computeScorecard(balls, { oversPerInnings: 1 }).innings[0].batting;
    const byName = Object.fromEntries(bat.map((b) => [b.name, b]));
    expect(byName[A[0]]).toMatchObject({ runs: 1, balls: 2, out: true, howOut: `b ${B[6]}` });
    expect(byName[A[1]]).toMatchObject({ runs: 8, balls: 3, fours: 2, sixes: 0, out: false, strikeRate: 266.7 });
    expect(byName[A[2]]).toMatchObject({ runs: 6, balls: 2, sixes: 1, out: false, strikeRate: 300 });
  });

  it('builds the bowling card: wides and no-balls count against the bowler, byes do not', () => {
    const { balls } = play(INNINGS_1);
    const [bowler] = computeScorecard(balls, { oversPerInnings: 1 }).innings[0].bowling;
    expect(bowler).toMatchObject({ name: B[6], legalBalls: 6, overs: '1.0', runs: 17, wickets: 1, economy: 17, wides: 1, noBalls: 1 });
  });

  it('shows the target, runs needed, balls left and required rate during the chase', () => {
    const { balls } = play([...INNINGS_1, ...INNINGS_2.slice(0, 3)]);
    const card = computeScorecard(balls, { oversPerInnings: 1 });
    expect(card.currentInnings).toBe(2);
    expect(card.target).toBe(19);
    expect(card.innings[1]).toMatchObject({ battingTeam: TEAM_B, runs: 16, overs: '0.3', runRate: 32 });
    expect(card).toMatchObject({ runsNeeded: 3, ballsLeft: 3, requiredRunRate: 6, status: 'live', result: null });
    expect(card.summary).toMatchObject({ battingTeam: TEAM_B, runs: 16, wickets: 0, overs: '0.3' });
  });

  it('reports the innings break with the target before the chase starts', () => {
    const { balls } = play(INNINGS_1);
    const card = computeScorecard(balls, { oversPerInnings: 1 });
    expect(card).toMatchObject({ status: 'innings_break', currentInnings: 2, target: 19, runsNeeded: 19, ballsLeft: 6, requiredRunRate: 19 });
    expect(card.summary).toMatchObject({ battingTeam: TEAM_A, runs: 18 });
  });

  it('ends the match when the target is reached and states the result', () => {
    const { balls, state } = play([...INNINGS_1, ...INNINGS_2]);
    const card = computeScorecard(balls, { oversPerInnings: 1 });
    expect(state.matchOver).toBe(true);
    expect(card.result).toBe(`${TEAM_B} won by 9 wickets`);
    expect(card.status).toBe('completed');
    expect(card.innings[1]).toMatchObject({ runs: 19, wickets: 1, overs: '1.0', complete: true });
    expect(card.fallOfWickets ?? card.innings[1].fallOfWickets).toEqual([{ wicket: 1, runs: 16, overs: '0.4', batter: B[0] }]);
  });

  it('counts a maiden over', () => {
    const { balls } = play([run(0), run(0), run(0), run(0), run(0), run(0)], 2);
    const [bowler] = computeScorecard(balls, { oversPerInnings: 2 }).innings[0].bowling;
    expect(bowler).toMatchObject({ maidens: 1, runs: 0, overs: '1.0', economy: 0 });
  });

  it('is empty before the first ball', () => {
    const card = computeScorecard([], { oversPerInnings: 20 });
    expect(card).toMatchObject({ status: 'scheduled', innings: [], summary: null, target: null, lastSeq: null });
  });
});

describe('engine rules', () => {
  it('a wide does not count as a ball, so the over continues', () => {
    const { balls } = play([run(0), run(0), wide(), run(0), run(0), run(0), run(0)], 2);
    expect(balls[6]).toMatchObject({ over: 1, ballInOver: 6 });
    expect(balls[2]).toMatchObject({ legal: false, ballInOver: 2 });
  });

  it('rejects a bowled dismissal on a free hit', () => {
    let state = newGame({ oversPerInnings: 2 });
    state = applyDelivery(state, noball(0)).state;
    expect(state.freeHit).toBe(true);
    expect(() => applyDelivery(state, wicket('bowled'))).toThrow(/free hit/);
    expect(() => applyDelivery(state, wicket('runout'))).not.toThrow();
  });

  it('a run out at the non-striker end brings the new batter in at that end', () => {
    const { balls } = play([wicket('runout', 'non'), run(0)], 2);
    expect(balls[0].dismissed).toBe(A[1]);
    expect(balls[1]).toMatchObject({ batter: A[0], nonStriker: A[2] });
  });

  it('changes the bowler every over and swaps strike at the end of the over', () => {
    const { balls } = play([run(0), run(0), run(0), run(0), run(0), run(1), run(0)], 2);
    expect(balls[5].bowler).toBe(B[6]);
    expect(balls[6].bowler).toBe(B[7]);
    // A[0] faced the 1 off the last ball (strike to A[1]), then the over-end swap gives it back to A[0].
    expect(balls[6].batter).toBe(A[0]);
  });
});
