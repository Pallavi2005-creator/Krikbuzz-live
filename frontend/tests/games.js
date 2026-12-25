/** Real games from the backend's own engine, as the messages the website receives. */
import { applyDelivery, createGame, generateDelivery } from '../../backend/src/sim/engine.js';
import { ballLabel, oversText } from '../../backend/src/sim/rules.js';
import { mulberry32 } from '../../backend/src/sim/rng.js';
import { SQUADS, TEAM_A, TEAM_B } from '../../backend/src/sim/teams.js';
import { compactScorecard, computeScorecard } from '../../backend/src/services/scorecard.js';

export { computeScorecard };

export function playGame({ seed = 1, overs = 20, gameNo = 1, firstSeq = 1 } = {}) {
  const rng = mulberry32(seed);
  let state = createGame({ gameNo, teamA: TEAM_A, teamB: TEAM_B, battingFirst: TEAM_A, oversPerInnings: overs, squads: SQUADS });
  const messages = [];
  while (!state.matchOver) {
    const { ball: b, state: next } = applyDelivery(state, generateDelivery(state, rng));
    const ball = {
      seq: firstSeq + messages.length, matchId: 'demo', gameNo, innings: b.innings, battingTeam: b.battingTeam, bowlingTeam: b.bowlingTeam, over: b.overNo,
      ballInOver: b.ballInOver, legal: b.legal, batter: b.batter, nonStriker: b.nonStriker, bowler: b.bowler, runsBat: b.runsBat, extras: b.extras,
      extraType: b.extraType, runs: b.runsBat + b.extras, isWicket: b.isWicket, wicketKind: b.wicketKind, dismissed: b.dismissed, freeHit: b.freeHit,
      totalRuns: b.totalRuns, totalWickets: b.totalWickets, legalBalls: b.legalBalls, overs: oversText(b.legalBalls), label: ballLabel(b),
      commentary: `Ball ${firstSeq + messages.length}.`, commentarySource: 'template', createdAt: new Date(0).toISOString(),
    };
    messages.push({ type: 'ball', ...ball, scorecard: compactScorecard(ball, { oversPerInnings: overs, target: next.target }) });
    state = next;
  }
  return messages;
}

export const match = { id: 'demo', title: `${TEAM_A} vs ${TEAM_B}`, gameNo: 1, status: 'live', simulator: { state: 'running', msPerBall: 2500 } };

export function snapshotAt(messages, n, overs = 20) {
  const balls = messages.slice(0, n);
  return {
    type: 'snapshot', seq: balls.at(-1).seq, match, scorecard: computeScorecard(balls, { oversPerInnings: overs, gameNo: balls[0].gameNo }), balls: balls.slice(-24),
    predictionWindow: { matchId: 'demo', status: 'open', gameNo: 1, innings: 1, over: 3 }, leaderboard: [],
  };
}
