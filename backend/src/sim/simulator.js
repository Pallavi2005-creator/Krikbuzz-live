/**
 * Runs the always-live demo match: one delivery every ms_per_ball (default 2.5 s), looping
 * through games forever. Each delivery is stored in Postgres, then published on the bus.
 *
 * Leadership: only the instance holding a Postgres advisory lock for the match bowls; others
 * retry every few seconds and take over if the leader dies (its session lock is released).
 * Restart safety: the leader rebuilds the engine state by replaying the current game's balls,
 * and seq always comes from matches.last_seq, so it never resets or repeats.
 * Admin controls (pause/resume/speed/reset) are columns on the match row, read every tick,
 * so they work whichever instance received the request.
 */
import { applyDelivery, createGame, generateDelivery, replayGame } from './engine.js';
import { matchUpdateFor, persistBall } from './persist.js';
import { SQUADS } from './teams.js';
import { BALL_COLUMNS, toApiBall } from '../services/balls.js';
import { compactScorecard } from '../services/scorecard.js';

export class MatchSimulator {
  /**
   * @param {{ pool: import('pg').Pool, bus: import('node:events').EventEmitter, logger: any,
   *           matchId?: string, oversPerInnings?: number, squads?: Record<string,string[]>,
   *           rng?: () => number, lockRetryMs?: number }} opts
   */
  constructor({ pool, bus, logger, matchId = 'demo', oversPerInnings = 20, squads = SQUADS, rng = Math.random, lockRetryMs = 5000 }) {
    this.pool = pool;
    this.bus = bus;
    this.log = logger.child({ component: 'simulator', matchId });
    this.matchId = matchId;
    this.oversPerInnings = oversPerInnings;
    this.squads = squads;
    this.rng = rng;
    this.lockRetryMs = lockRetryMs;
    this.lockKey = `krikbuzz:sim:${matchId}`;
    this.client = null;
    this.running = false;
    this.timer = null;
    this.inflight = null;
    this.state = null;
    this.match = null;
    this.msPerBall = 2500;
    this.resetToken = 0;
  }

  get isLeader() {
    return this.client !== null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.#acquire();
  }

  async stop() {
    this.running = false;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.inflight) await this.inflight.catch(() => {});
    await this.#release();
  }

  #retryLater() {
    if (!this.running) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.#acquire(), this.lockRetryMs);
  }

  async #acquire() {
    if (!this.running || this.client) return;
    let client;
    try {
      client = await this.pool.connect();
      const { rows } = await client.query('SELECT pg_try_advisory_lock(hashtext($1)) AS ok', [this.lockKey]);
      if (!rows[0].ok) {
        client.release();
        this.#retryLater();
        return;
      }
      this.client = client;
      this.onClientError = (err) => this.#loseLeadership(err);
      client.on('error', this.onClientError);
      // If this host vanishes without closing the connection, Postgres notices in seconds and
      // frees the lock, instead of after the default two hours. Not supported everywhere.
      await client.query('SET tcp_keepalives_idle = 5; SET tcp_keepalives_interval = 2; SET tcp_keepalives_count = 3').catch(() => {});
      await this.#loadState();
      this.log.info({ gameNo: this.match.game_no, lastSeq: this.match.last_seq }, 'simulator is the leader');
      this.#schedule(0);
    } catch (err) {
      this.log.error({ err }, 'could not start simulator, retrying');
      if (client) {
        if (this.client === client) this.client = null;
        client.release(true);
      }
      this.#retryLater();
    }
  }

  async #release() {
    const client = this.client;
    if (!client) return;
    this.client = null;
    try {
      await client.query('SELECT pg_advisory_unlock(hashtext($1))', [this.lockKey]);
    } catch {
      /* connection already gone: the lock went with it */
    }
    client.removeListener('error', this.onClientError);
    client.release();
  }

  #loseLeadership(err) {
    this.log.error({ err }, 'lost database connection, giving up leadership');
    clearTimeout(this.timer);
    const client = this.client;
    this.client = null;
    this.state = null;
    if (client) {
      client.removeListener('error', this.onClientError);
      client.release(true);
    }
    this.#retryLater();
  }

  async #loadState() {
    const { rows: [match] } = await this.client.query('SELECT * FROM matches WHERE id = $1', [this.matchId]);
    if (!match) throw new Error(`Match ${this.matchId} does not exist`);
    this.match = match;
    this.msPerBall = match.ms_per_ball;
    this.resetToken = match.reset_token;
    this.state = null;
    if (match.game_no === 0 || match.status === 'completed' || !match.batting_first) return;
    const { rows } = await this.client.query(
      `SELECT ${BALL_COLUMNS} FROM balls WHERE match_id = $1 AND game_no = $2 ORDER BY seq`,
      [this.matchId, match.game_no],
    );
    const state = replayGame(
      {
        gameNo: match.game_no,
        teamA: match.team_a,
        teamB: match.team_b,
        battingFirst: match.batting_first,
        oversPerInnings: match.overs_per_innings,
        squads: this.squads,
      },
      rows,
    );
    this.state = state.matchOver ? null : state;
  }

  #schedule(delay) {
    if (!this.running || !this.client) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.inflight = this.#tick().finally(() => {
        this.inflight = null;
      });
    }, delay);
  }

  async #tick() {
    const startedAt = Date.now();
    try {
      const { rows: [ctl] } = await this.client.query(
        'SELECT sim_state, ms_per_ball, reset_token FROM matches WHERE id = $1',
        [this.matchId],
      );
      if (!ctl) throw new Error(`Match ${this.matchId} disappeared`);
      this.msPerBall = ctl.ms_per_ball;
      if (ctl.reset_token !== this.resetToken) {
        this.resetToken = ctl.reset_token;
        this.state = null;
        this.log.info('reset requested: starting a new game');
      }
      if (ctl.sim_state === 'running') {
        if (!this.state) await this.#startGame();
        await this.#bowl();
      }
    } catch (err) {
      if (this.client) this.log.error({ err }, 'simulator tick failed');
    } finally {
      this.#schedule(Math.max(0, this.msPerBall - (Date.now() - startedAt)));
    }
  }

  async #startGame() {
    const gameNo = this.match.game_no + 1;
    const battingFirst = this.rng() < 0.5 ? this.match.team_a : this.match.team_b;
    const { rows: [match] } = await this.client.query(
      `UPDATE matches SET game_no = $2, status = 'live', current_innings = 1, batting_first = $3,
         target = NULL, result = NULL, overs_per_innings = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [this.matchId, gameNo, battingFirst, this.oversPerInnings],
    );
    this.match = match;
    this.state = createGame({
      gameNo,
      teamA: match.team_a,
      teamB: match.team_b,
      battingFirst,
      oversPerInnings: match.overs_per_innings,
      squads: this.squads,
    });
    this.log.info({ gameNo, battingFirst }, 'new game');
    this.bus.emit('game_start', { matchId: this.matchId, gameNo, battingFirst, oversPerInnings: match.overs_per_innings });
  }

  async #bowl() {
    const outcome = generateDelivery(this.state, this.rng);
    const { ball, state, events } = applyDelivery(this.state, outcome);
    const row = await persistBall(this.client, this.matchId, ball, matchUpdateFor(state, events));
    const storedAt = new Date().toISOString(); // committed: fan-out latency is measured from here
    this.state = state.matchOver ? null : state;
    this.match.last_seq = row.seq;
    if (state.matchOver) this.match.status = 'completed';

    const apiBall = toApiBall(row);
    const scorecard = compactScorecard(apiBall, { oversPerInnings: state.oversPerInnings, target: state.target });
    this.bus.emit('ball', { matchId: this.matchId, ball: apiBall, scorecard, storedAt });
    if (events.includes('over_end')) {
      this.bus.emit('over_end', { matchId: this.matchId, gameNo: ball.gameNo, innings: ball.innings, over: ball.overNo });
    }
    if (events.includes('innings_end')) {
      this.bus.emit('innings_end', {
        matchId: this.matchId,
        gameNo: ball.gameNo,
        innings: ball.innings,
        runs: ball.totalRuns,
        wickets: ball.totalWickets,
        legalBalls: ball.legalBalls,
        target: ball.innings === 1 ? state.target : null,
        overComplete: events.includes('over_end'),
      });
    }
    if (events.includes('match_end')) {
      this.bus.emit('match_end', { matchId: this.matchId, gameNo: ball.gameNo, result: state.result });
    }
  }
}
