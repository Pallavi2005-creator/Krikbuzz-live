/** Maps a balls row to the JSON shape used by the REST API and WebSocket messages. */
import { ballLabel, oversText } from '../sim/rules.js';

export const BALL_COLUMNS = `match_id, seq, game_no, innings, batting_team, bowling_team, over_no, ball_in_over,
  legal, batter, non_striker, bowler, runs_bat, extras, extra_type, is_wicket, wicket_kind, dismissed,
  free_hit, total_runs, total_wickets, legal_balls, commentary, commentary_source, created_at`;

export function toApiBall(r) {
  const extraType = r.extra_type;
  return {
    seq: r.seq,
    matchId: r.match_id,
    gameNo: r.game_no,
    innings: r.innings,
    battingTeam: r.batting_team,
    bowlingTeam: r.bowling_team,
    over: r.over_no,
    ballInOver: r.ball_in_over,
    legal: r.legal,
    batter: r.batter,
    nonStriker: r.non_striker,
    bowler: r.bowler,
    runsBat: r.runs_bat,
    extras: r.extras,
    extraType,
    runs: r.runs_bat + r.extras,
    isWicket: r.is_wicket,
    wicketKind: r.wicket_kind,
    dismissed: r.dismissed,
    freeHit: r.free_hit,
    totalRuns: r.total_runs,
    totalWickets: r.total_wickets,
    legalBalls: r.legal_balls,
    overs: oversText(r.legal_balls),
    label: ballLabel({ extraType, extras: r.extras, runsBat: r.runs_bat, isWicket: r.is_wicket }),
    commentary: r.commentary,
    commentarySource: r.commentary_source,
    createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
  };
}
