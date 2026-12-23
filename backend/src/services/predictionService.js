/** Predictions: placing them, the open window, scoring finished overs and the leaderboard. */
import { HttpError } from '../errors.js';
import { bucketFor, BUCKETS, EXACT_POINTS, isOverOpen, nextOpenOver, pointsFor, predictionPosition } from './predictionRules.js';

async function lastBallOfGame(db, match) {
  if (match.game_no === 0) return null;
  const { rows } = await db.query(
    'SELECT innings, over_no FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq DESC LIMIT 1',
    [match.id, match.game_no],
  );
  return rows[0] || null;
}

/** Client shape of the window: { status: 'open', gameNo, innings, over } or { status: 'closed', ... nulls }. */
export function toWindow(matchId, next, gameNo) {
  return next
    ? { matchId, status: 'open', ...next }
    : { matchId, status: 'closed', gameNo, innings: null, over: null };
}

export async function getPredictionWindow(db, match) {
  const position = predictionPosition(match, await lastBallOfGame(db, match));
  return toWindow(match.id, nextOpenOver(position, match.overs_per_innings), position.gameNo);
}

/**
 * Stores a prediction if its over has not started. The match row is locked FOR SHARE: the
 * simulator updates that row in the transaction that stores a ball, so the first ball of an
 * over and a prediction for it can never overlap. Whichever commits first wins.
 */
export async function placePrediction(pool, { matchId, userId, innings, over, bucket }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [match] } = await client.query('SELECT * FROM matches WHERE id = $1 FOR SHARE', [matchId]);
    if (!match) throw new HttpError(404, 'Match not found');
    if (over > match.overs_per_innings) {
      throw new HttpError(400, `over: this match has ${match.overs_per_innings} overs per innings`);
    }
    const position = predictionPosition(match, await lastBallOfGame(client, match));
    if (!isOverOpen(position, innings, over)) {
      throw new HttpError(423, `Predictions for over ${over} of innings ${innings} are locked: the over has already started or finished`, {
        code: 'PREDICTION_LOCKED',
      });
    }
    const { rows: [row] } = await client.query(
      `INSERT INTO predictions (match_id, user_id, game_no, innings, over_no, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (match_id, user_id, game_no, innings, over_no) DO NOTHING RETURNING *`,
      [matchId, userId, position.gameNo, innings, over, bucket],
    );
    if (!row) throw new HttpError(409, `You have already predicted over ${over} of innings ${innings}`, { code: 'ALREADY_PREDICTED' });
    await client.query('COMMIT');
    return toApiPrediction(row, match);
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** void = the over was never completed (innings ended first, or an admin reset the game). */
function predictionStatus(row, match) {
  if (row.scored_at) return 'scored';
  if (row.game_no < match.game_no) return 'void';
  if (row.game_no === match.game_no && (row.innings < match.current_innings || match.status === 'completed')) return 'void';
  return 'pending';
}

function toApiPrediction(row, match) {
  return {
    id: Number(row.id),
    matchId: row.match_id,
    gameNo: row.game_no,
    innings: row.innings,
    over: row.over_no,
    bucket: row.bucket,
    status: predictionStatus(row, match),
    actualRuns: row.actual_runs,
    actualBucket: row.actual_runs === null ? null : bucketFor(row.actual_runs),
    points: row.points,
    createdAt: row.created_at.toISOString(),
  };
}

/** The fan's predictions for one game, or for the current game and the upcoming one. */
export async function getUserPredictions(db, match, userId, gameNo = null) {
  const { rows } = await db.query(
    `SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2
       AND CASE WHEN $3::int IS NULL THEN game_no >= $4 ELSE game_no = $3 END
     ORDER BY game_no, innings, over_no`,
    [match.id, userId, gameNo, match.game_no],
  );
  return rows.map((r) => toApiPrediction(r, match));
}

/**
 * Scores every finished over that still has unscored predictions. Safe to call any number of
 * times, from any instance: a prediction is only updated while scored_at is null, and overs
 * missed because of a crash are picked up by the next call.
 * An over is finished after 6 legal balls, or when the innings ends inside it (all out or
 * target reached), in which case the runs scored so far count.
 */
export async function scoreFinishedOvers(db, matchId) {
  const { rows: overs } = await db.query(
    `SELECT o.*, (SELECT max(b1.total_runs) FROM balls b1
                  WHERE b1.match_id = $1 AND b1.game_no = o.game_no AND b1.innings = 1) AS first_innings
     FROM (
       SELECT p.game_no, p.innings, p.over_no,
              sum(b.runs_bat + b.extras)::int AS runs,
              count(*) FILTER (WHERE b.legal)::int AS legal,
              max(b.total_wickets) AS wickets,
              max(b.total_runs) AS total
       FROM (SELECT DISTINCT game_no, innings, over_no FROM predictions
             WHERE match_id = $1 AND scored_at IS NULL) p
       JOIN balls b ON b.match_id = $1 AND b.game_no = p.game_no AND b.innings = p.innings AND b.over_no = p.over_no
       GROUP BY p.game_no, p.innings, p.over_no
     ) o ORDER BY o.game_no, o.innings, o.over_no`,
    [matchId],
  );
  const scored = [];
  for (const o of overs) {
    const finished = o.legal === 6 || o.wickets >= 10 || (o.innings === 2 && o.total > o.first_innings);
    if (!finished) continue;
    const actual = bucketFor(o.runs);
    const { rowCount } = await db.query(
      `UPDATE predictions SET actual_runs = $5, scored_at = now(),
         points = CASE bucket WHEN '${BUCKETS[0]}' THEN $6::int WHEN '${BUCKETS[1]}' THEN $7::int ELSE $8::int END
       WHERE match_id = $1 AND game_no = $2 AND innings = $3 AND over_no = $4 AND scored_at IS NULL`,
      [matchId, o.game_no, o.innings, o.over_no, o.runs, ...BUCKETS.map((b) => pointsFor(b, actual))],
    );
    if (rowCount) scored.push({ gameNo: o.game_no, innings: o.innings, over: o.over_no, runs: o.runs, bucket: actual, predictions: rowCount });
  }
  return scored;
}

/** Ranked by points, then exact predictions; fans level on both share a rank. */
export async function getLeaderboard(db, matchId, gameNo, limit = 100) {
  const { rows } = await db.query(
    `SELECT rank() OVER (ORDER BY t.points DESC, t.correct DESC)::int AS rank,
            t.user_id, u.name, t.points, t.correct, t.predictions
     FROM (
       SELECT user_id, coalesce(sum(points), 0)::int AS points,
              count(*) FILTER (WHERE points = $3)::int AS correct,
              count(*)::int AS predictions,
              min(created_at) AS first_at
       FROM predictions WHERE match_id = $1 AND game_no = $2 GROUP BY user_id
     ) t JOIN users u ON u.id = t.user_id
     ORDER BY t.points DESC, t.correct DESC, t.first_at, t.user_id
     LIMIT $4`,
    [matchId, gameNo, EXACT_POINTS, limit],
  );
  return rows.map((r) => ({
    rank: r.rank, userId: r.user_id, name: r.name, points: r.points, correct: r.correct, predictions: r.predictions,
  }));
}
