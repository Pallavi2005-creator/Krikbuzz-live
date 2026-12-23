/**
 * Prediction rules (pure). Overs are numbered from 1, exactly like `over` in the balls data.
 * Points: exact bucket 10, adjacent bucket 3, otherwise 0.
 */
export const BUCKETS = ['0-5', '6-10', '11+'];
export const EXACT_POINTS = 10;
export const ADJACENT_POINTS = 3;

/** Bucket for the runs of an over, extras included. */
export function bucketFor(runs) {
  if (runs <= 5) return '0-5';
  return runs <= 10 ? '6-10' : '11+';
}

export function pointsFor(predicted, actual) {
  const distance = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  if (distance === 0) return EXACT_POINTS;
  return distance === 1 ? ADJACENT_POINTS : 0;
}

/**
 * Where predictions stand: the game they count for and the last over that has started in it.
 * Once a game is completed, predictions are for the next one, which starts within seconds.
 * @param {object} match matches row
 * @param {{ innings: number, over_no: number } | null} lastBall last ball of match.game_no
 */
export function predictionPosition(match, lastBall) {
  if (match.status === 'completed' || match.game_no === 0) {
    return { gameNo: match.game_no + 1, innings: 1, startedOver: 0 };
  }
  const innings = match.current_innings;
  return { gameNo: match.game_no, innings, startedOver: lastBall?.innings === innings ? lastBall.over_no : 0 };
}

/** An over is open until its first ball is bowled. Earlier innings are always closed. */
export function isOverOpen(position, innings, over) {
  return innings > position.innings || (innings === position.innings && over > position.startedOver);
}

/** The next over to be bowled (what the UI should offer), or null in the last over of a game. */
export function nextOpenOver(position, oversPerInnings) {
  const { gameNo, innings, startedOver } = position;
  if (startedOver < oversPerInnings) return { gameNo, innings, over: startedOver + 1 };
  return innings === 1 ? { gameNo, innings: 2, over: 1 } : null;
}
