/** Shared test helpers: database reset and scripted games through the real engine. */
import { createPool } from '../src/db/pool.js';
import { ensureDemoMatch } from '../src/services/matchService.js';
import { applyDelivery, createGame, generateDelivery } from '../src/sim/engine.js';
import { matchUpdateFor, persistBall } from '../src/sim/persist.js';
import { SQUADS, TEAM_A, TEAM_B } from '../src/sim/teams.js';
import { ballLabel } from '../src/sim/rules.js';
import { mulberry32 } from '../src/sim/rng.js';

export function testPool() {
  return createPool(process.env.DATABASE_URL);
}

export async function resetDb(pool, { oversPerInnings = 20, msPerBall = 2500 } = {}) {
  await pool.query('TRUNCATE balls, innings_summaries, predictions, chat_messages, users, matches RESTART IDENTITY CASCADE');
  await ensureDemoMatch(pool, { oversPerInnings, msPerBall });
}

export function newGame({ gameNo = 1, oversPerInnings = 20, battingFirst = TEAM_A } = {}) {
  return createGame({ gameNo, teamA: TEAM_A, teamB: TEAM_B, battingFirst, oversPerInnings, squads: SQUADS });
}

/** Plays random deliveries (seeded) until the match ends; returns engine balls. */
export function playRandomGame({ seed = 1, oversPerInnings = 20, battingFirst = TEAM_A } = {}) {
  const rng = mulberry32(seed);
  let state = newGame({ oversPerInnings, battingFirst });
  const balls = [];
  while (!state.matchOver) {
    const res = applyDelivery(state, generateDelivery(state, rng));
    balls.push({ ...res.ball, events: res.events });
    state = res.state;
  }
  return { balls, state };
}

/** Writes n random deliveries of game 1 into the demo match, like the simulator would. */
export async function insertDemoBalls(pool, n, { seed = 7, oversPerInnings = 20 } = {}) {
  const rng = mulberry32(seed);
  await pool.query(
    `UPDATE matches SET game_no = 1, batting_first = $1, overs_per_innings = $2, status = 'live' WHERE id = 'demo'`,
    [TEAM_A, oversPerInnings],
  );
  let state = newGame({ oversPerInnings });
  const client = await pool.connect();
  const rows = [];
  try {
    for (let i = 0; i < n && !state.matchOver; i += 1) {
      const { ball, state: next, events } = applyDelivery(state, generateDelivery(state, rng));
      rows.push(await persistBall(client, 'demo', ball, matchUpdateFor(next, events)));
      state = next;
    }
  } finally {
    client.release();
  }
  return rows;
}

/** Converts an engine ball to the API shape the scorecard expects. */
export function engineToApi(ball, seq) {
  return {
    seq,
    gameNo: ball.gameNo,
    innings: ball.innings,
    battingTeam: ball.battingTeam,
    bowlingTeam: ball.bowlingTeam,
    over: ball.overNo,
    ballInOver: ball.ballInOver,
    legal: ball.legal,
    batter: ball.batter,
    nonStriker: ball.nonStriker,
    bowler: ball.bowler,
    runsBat: ball.runsBat,
    extras: ball.extras,
    extraType: ball.extraType,
    runs: ball.runsBat + ball.extras,
    isWicket: ball.isWicket,
    wicketKind: ball.wicketKind,
    dismissed: ball.dismissed,
    freeHit: ball.freeHit,
    totalRuns: ball.totalRuns,
    totalWickets: ball.totalWickets,
    legalBalls: ball.legalBalls,
    label: ballLabel(ball),
  };
}
