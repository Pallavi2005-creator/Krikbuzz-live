/**
 * Turns the simulator's domain events into client messages, on the instance that is bowling:
 *   ball -> "ball", and "prediction_window" (locked / open) when an over starts;
 *   end of over -> score predictions, then "leaderboard";
 *   innings_end / match_end -> messages of the same name.
 */
import { getMatchRow } from '../services/matchService.js';
import { getLeaderboard, scoreFinishedOvers, toWindow } from '../services/predictionService.js';
import { nextOpenOver, predictionPosition } from '../services/predictionRules.js';

const LEADERBOARD_TOP = 20;
const sameOver = (a, b) => Boolean(a && b) && a.gameNo === b.gameNo && a.innings === b.innings && a.over === b.over;

export class MatchEvents {
  constructor({ db, bus, broadcaster, logger }) {
    this.db = db;
    this.bus = bus;
    this.broadcaster = broadcaster;
    this.log = logger.child({ component: 'match-events' });
    this.openOver = new Map(); // matchId -> last announced open over
    this.scoring = Promise.resolve(); // one at a time, so leaderboards go out in order
    this.handlers = {
      ball: (e) => this.#onBall(e),
      game_start: (e) => this.#setWindow(e.matchId, { gameNo: e.gameNo, innings: 1, over: 1 }, e.gameNo),
      over_end: (e) => this.#score(e.matchId, e.gameNo),
      innings_end: (e) => this.#onInningsEnd(e),
      match_end: (e) => broadcaster.publish(e.matchId, { type: 'match_end', ...e }),
    };
  }

  start() {
    for (const [name, handler] of Object.entries(this.handlers)) this.bus.on(name, handler);
  }

  async stop() {
    for (const [name, handler] of Object.entries(this.handlers)) this.bus.off(name, handler);
    await this.scoring;
  }

  #onBall({ matchId, ball, scorecard, storedAt }) {
    this.broadcaster.publish(matchId, { type: 'ball', ...ball, scorecard, storedAt });
    const position = predictionPosition(
      { status: scorecard.status, game_no: ball.gameNo, current_innings: scorecard.status === 'innings_break' ? 2 : ball.innings },
      { innings: ball.innings, over_no: ball.over },
    );
    this.#setWindow(matchId, nextOpenOver(position, scorecard.oversPerInnings), position.gameNo);
  }

  #setWindow(matchId, next, gameNo) {
    const previous = this.openOver.get(matchId);
    if (previous !== undefined && (sameOver(previous, next) || (previous === null && next === null))) return;
    this.openOver.set(matchId, next);
    if (previous) this.broadcaster.publish(matchId, { type: 'prediction_window', matchId, status: 'locked', ...previous });
    if (next) this.broadcaster.publish(matchId, { type: 'prediction_window', ...toWindow(matchId, next, gameNo) });
  }

  #onInningsEnd(e) {
    this.broadcaster.publish(e.matchId, { type: 'innings_end', ...e });
    if (!e.overComplete) this.#score(e.matchId, e.gameNo); // ended inside an over (all out or target reached)
  }

  #score(matchId, gameNo) {
    this.scoring = this.scoring
      .then(async () => {
        const scored = await scoreFinishedOvers(this.db, matchId);
        this.broadcaster.publish(matchId, {
          type: 'leaderboard',
          matchId,
          gameNo,
          scored: scored.filter((s) => s.gameNo === gameNo).at(-1) ?? null,
          leaderboard: await getLeaderboard(this.db, matchId, gameNo, LEADERBOARD_TOP),
        });
      })
      .catch((err) => this.log.error({ err, matchId }, 'scoring failed; the next over will retry'));
  }

  /** Scores overs that finished while the server was down. */
  async recover(matchId) {
    if (await getMatchRow(this.db, matchId)) await scoreFinishedOvers(this.db, matchId);
  }
}
