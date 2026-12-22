/**
 * Writes one delivery atomically: bumps the match's last_seq (the next seq), updates the
 * match status and inserts the ball, in one transaction on the given client.
 */
import { BALL_COLUMNS } from '../services/balls.js';

/**
 * @param {import('pg').PoolClient} client
 * @param {string} matchId
 * @param {object} ball engine ball (camelCase)
 * @param {{ status: string, currentInnings: number, target: number|null, result: string|null }} matchUpdate
 * @returns {Promise<object>} the inserted balls row
 */
export async function persistBall(client, matchId, ball, matchUpdate) {
  await client.query('BEGIN');
  try {
    const { rows: [m] } = await client.query(
      `UPDATE matches SET last_seq = last_seq + 1, status = $2, current_innings = $3, target = $4,
         result = $5, updated_at = now()
       WHERE id = $1 RETURNING last_seq`,
      [matchId, matchUpdate.status, matchUpdate.currentInnings, matchUpdate.target, matchUpdate.result],
    );
    if (!m) throw new Error(`Match ${matchId} not found`);
    const { rows: [row] } = await client.query(
      `INSERT INTO balls (match_id, seq, game_no, innings, batting_team, bowling_team, over_no, ball_in_over,
         legal, batter, non_striker, bowler, runs_bat, extras, extra_type, is_wicket, wicket_kind, dismissed,
         free_hit, total_runs, total_wickets, legal_balls)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22)
       RETURNING ${BALL_COLUMNS}`,
      [
        matchId, m.last_seq, ball.gameNo, ball.innings, ball.battingTeam, ball.bowlingTeam, ball.overNo,
        ball.ballInOver, ball.legal, ball.batter, ball.nonStriker, ball.bowler, ball.runsBat, ball.extras,
        ball.extraType, ball.isWicket, ball.wicketKind, ball.dismissed, ball.freeHit, ball.totalRuns,
        ball.totalWickets, ball.legalBalls,
      ],
    );
    await client.query('COMMIT');
    return row;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  }
}

/** Status the match row should show after a delivery. */
export function matchUpdateFor(nextState, events) {
  return {
    status: nextState.matchOver ? 'completed' : events.includes('innings_end') ? 'innings_break' : 'live',
    currentInnings: nextState.innings,
    target: nextState.target,
    result: nextState.result,
  };
}
