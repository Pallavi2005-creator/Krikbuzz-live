/** Database reads for matches, balls and scorecards. */
import { BALL_COLUMNS, toApiBall } from './balls.js';
import { compactScorecard, computeScorecard } from './scorecard.js';
import { TEAM_A, TEAM_B } from '../sim/teams.js';

export async function getMatchRow(db, id) {
  const { rows } = await db.query('SELECT * FROM matches WHERE id = $1', [id]);
  return rows[0] || null;
}

export async function listMatchRows(db) {
  const { rows } = await db.query('SELECT * FROM matches ORDER BY created_at');
  return rows;
}

/** Balls with seq > since, ascending. Fetches limit+1 rows to know if more remain. */
export async function getBallsSince(db, matchId, since, limit) {
  const { rows } = await db.query(
    `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
    [matchId, since, limit + 1],
  );
  const hasMore = rows.length > limit;
  const balls = (hasMore ? rows.slice(0, limit) : rows).map(toApiBall);
  return { balls, hasMore, next: balls.length ? balls[balls.length - 1].seq : since };
}

export async function getGameBalls(db, matchId, gameNo) {
  const { rows } = await db.query(
    `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq`,
    [matchId, gameNo],
  );
  return rows.map(toApiBall);
}

export async function buildScorecard(db, match, gameNo = match.game_no) {
  const balls = gameNo > 0 ? await getGameBalls(db, match.id, gameNo) : [];
  return computeScorecard(balls, { oversPerInnings: match.overs_per_innings, gameNo });
}

/** Pairs each ball with the compact scorecard as it stood after that ball (any mix of games). */
export async function withScorecards(db, match, balls) {
  const chases = [...new Set(balls.filter((b) => b.innings === 2).map((b) => b.gameNo))];
  const targets = new Map();
  if (chases.length) {
    const { rows } = await db.query(
      `SELECT game_no, max(total_runs) + 1 AS target FROM balls
       WHERE match_id = $1 AND innings = 1 AND game_no = ANY($2::int[]) GROUP BY game_no`,
      [match.id, chases],
    );
    for (const r of rows) targets.set(r.game_no, r.target);
  }
  return balls.map((ball) => ({
    ball,
    scorecard: compactScorecard(ball, {
      oversPerInnings: match.overs_per_innings,
      target: ball.innings === 2 ? targets.get(ball.gameNo) : null,
    }),
  }));
}

export function toApiMatch(m, scorecard = null) {
  return {
    id: m.id,
    title: m.title,
    teamA: m.team_a,
    teamB: m.team_b,
    status: m.status,
    gameNo: m.game_no,
    currentInnings: m.current_innings,
    battingFirst: m.batting_first,
    target: m.target,
    result: m.result,
    oversPerInnings: m.overs_per_innings,
    lastSeq: m.last_seq,
    simulator: { state: m.sim_state, msPerBall: m.ms_per_ball },
    score: scorecard?.summary ?? null,
  };
}

/** Creates the demo match row if it does not exist yet (never overwrites a running game). */
export async function ensureDemoMatch(db, { msPerBall = 2500, oversPerInnings = 20 } = {}) {
  await db.query(
    `INSERT INTO matches (id, title, team_a, team_b, overs_per_innings, ms_per_ball)
     VALUES ('demo', $1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
    [`${TEAM_A} vs ${TEAM_B}`, TEAM_A, TEAM_B, oversPerInnings, msPerBall],
  );
}
