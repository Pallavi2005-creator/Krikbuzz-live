/** Screen reader updates: wickets at once, otherwise the latest score at most every 15 s. */
import { currentInnings } from './matchState.js';

const EVERY_MS = 15_000;

export function createAnnouncer(say, { everyMs = EVERY_MS, now = Date.now } = {}) {
  let lastAt = -Infinity;
  let lastSeq = null;
  return (balls, scorecard) => {
    const innings = currentInnings(scorecard);
    const latest = balls[0];
    if (!innings || !latest || latest.seq === lastSeq) return;
    const fresh = lastSeq === null ? [latest] : balls.filter((b) => b.seq > lastSeq);
    const wicket = fresh.find((b) => b.isWicket);
    if (!wicket && now() - lastAt < everyMs) return;
    lastAt = now();
    lastSeq = latest.seq;
    const score = `${innings.battingTeam} ${innings.runs} for ${innings.wickets}, ${innings.overs} overs.`;
    say(`${wicket ? `Wicket, ${wicket.dismissed} out. ` : ''}${score} ${scorecard.result ?? latest.commentary ?? ''}`.trim());
  };
}
