/**
 * Turns the simulator's domain events into client messages, on the instance that is bowling:
 *   ball -> "ball", and "prediction_window" (locked / open) when an over starts;
 *   end of over -> score predictions, then "leaderboard";
 *   innings_end -> "innings_end" with a summary and 3 highlights, sent at once from templates and
 *     again (updated: true) if the AI wording arrives;  match_end -> "match_end".
 */
import { settleSoon } from '../llm/llmService.js';
import { getMatchRow } from '../services/matchService.js';
import { getLeaderboard, scoreFinishedOvers, toWindow } from '../services/predictionService.js';
import { nextOpenOver, predictionPosition } from '../services/predictionRules.js';

const LEADERBOARD_TOP = 20;
const sameOver = (a, b) => Boolean(a && b) && a.gameNo === b.gameNo && a.innings === b.innings && a.over === b.over;

export class MatchEvents {
  constructor({ db, bus, broadcaster, logger, summaries }) {
    this.db = db;
    this.summaries = summaries;
    this.improving = new Set();
    this.bus = bus;
    this.broadcaster = broadcaster;
    this.log = logger.child({ component: 'match-events' });
    this.openOver = new Map(); // matchId -> last announced open over
    this.queue = Promise.resolve(); // one at a time, so messages that need the database go out in order
    this.handlers = {
      ball: (e) => this.#onBall(e),
      game_start: (e) => this.#setWindow(e.matchId, { gameNo: e.gameNo, innings: 1, over: 1 }, e.gameNo),
      over_end: (e) => this.#score(e.matchId, e.gameNo),
      innings_end: (e) => this.#onInningsEnd(e),
      match_end: (e) => this.#enqueue('match end', async () => broadcaster.publish(e.matchId, { type: 'match_end', ...e })),
    };
  }

  start() {
    for (const [name, handler] of Object.entries(this.handlers)) this.bus.on(name, handler);
  }

  async stop() {
    for (const [name, handler] of Object.entries(this.handlers)) this.bus.off(name, handler);
    await this.queue;
    await settleSoon(Promise.all(this.improving));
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
    this.#enqueue('innings summary', async () => {
      let summary = null;
      try {
        summary = await this.summaries.create(e.matchId, e.gameNo, e.innings);
      } finally {
        this.broadcaster.publish(e.matchId, { type: 'innings_end', ...e, ...summary }); // sent even if the summary failed
      }
      const improving = this.#improve(e, summary).catch((err) => this.log.error({ err }, 'AI summary failed'));
      this.improving.add(improving);
      improving.finally(() => this.improving.delete(improving));
    });
    if (!e.overComplete) this.#score(e.matchId, e.gameNo); // ended inside an over (all out or target reached)
  }

  async #improve(e, summary) {
    const better = await this.summaries.improve(e.matchId, e.gameNo, e.innings, summary);
    if (better) this.broadcaster.publish(e.matchId, { type: 'innings_end', ...e, ...better, updated: true });
  }

  #enqueue(what, job) {
    this.queue = this.queue.then(job).catch((err) => this.log.error({ err }, `${what} failed`));
  }

  #score(matchId, gameNo) {
    this.#enqueue('scoring (the next over will retry)', async () => {
      const scored = await scoreFinishedOvers(this.db, matchId);
      this.broadcaster.publish(matchId, {
        type: 'leaderboard',
        matchId,
        gameNo,
        scored: scored.filter((s) => s.gameNo === gameNo).at(-1) ?? null,
        leaderboard: await getLeaderboard(this.db, matchId, gameNo, LEADERBOARD_TOP),
      });
    });
  }

  /** Scores overs that finished while the server was down. */
  async recover(matchId) {
    if (await getMatchRow(this.db, matchId)) await scoreFinishedOvers(this.db, matchId);
  }
}
