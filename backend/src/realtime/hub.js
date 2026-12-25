/**
 * WebSocket hub: GET /ws?matchId=<id>&since=<seq>&token=<jwt> on the API's HTTP server.
 *
 * No gaps, no duplicates, correct order. For each socket:
 *   1. it is registered first, in "buffering" mode: live messages are queued, not sent;
 *   2. balls with seq > since are read from Postgres and sent in order (or a snapshot if there
 *      is no since);
 *   3. the queue is flushed, skipping balls with seq <= lastSentSeq; then the socket is live.
 * A ball is always committed before it is published, so it is either in the read (2), in the
 * queue (3), or both, and lastSentSeq removes the overlap. If a live ball ever arrives with a
 * hole before it, the socket goes back to step 2 instead of showing a gap.
 */
import { WebSocket, WebSocketServer } from 'ws';
import { getBallsSince, getGameBalls, getMatchRow, toApiMatch, withScorecards } from '../services/matchService.js';
import { computeScorecard } from '../services/scorecard.js';
import { findUserById, verifyToken } from '../services/authService.js';
import { getLeaderboard, getPredictionWindow } from '../services/predictionService.js';
import { RealtimeMetrics } from './metrics.js';

const REPLAY_PAGE = 500;
const SNAPSHOT_BALLS = 24;
const LEADERBOARD_TOP = 20;
const DRAIN_TIMEOUT_MS = 15_000;
/** With no ball for this long, ask Postgres whether we missed some (Redis down, or the bowler died). */
const QUIET_MS = 4000;
const MAX_SEQ = 2_147_483_647;
/** A slow client may miss these (they are superseded or available over REST); never balls. */
const DROPPABLE = new Set(['chat', 'leaderboard']);

const ballMessage = ({ ball, scorecard }) => ({ type: 'ball', ...ball, scorecard });

export class RealtimeHub {
  /**
   * @param {{ db: import('pg').Pool, broadcaster: any, logger: any, heartbeatMs?: number,
   *           maxBufferedBytes?: number, metricsLogMs?: number }} opts
   */
  constructor({ db, broadcaster, logger, heartbeatMs = 20_000, maxBufferedBytes = 1_000_000, metricsLogMs = 60_000 }) {
    this.db = db;
    this.log = logger.child({ component: 'ws' });
    this.maxBufferedBytes = maxBufferedBytes;
    this.metrics = new RealtimeMetrics();
    /** @type {Map<string, Set<object>>} matchId -> clients */
    this.rooms = new Map();
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 2048 });
    this.unsubscribe = broadcaster.subscribe((matchId, message) => this.#broadcast(matchId, message));
    this.heartbeat = setInterval(() => this.#checkAlive(), heartbeatMs);
    this.metricsTimer = setInterval(() => {
      if (this.wss.clients.size) this.log.info(this.getMetrics(), 'realtime metrics');
    }, metricsLogMs);
    this.lastBallAt = new Map();
    this.watchdog = setInterval(() => this.#catchUpQuietRooms(), 1500);
    this.watchdog.unref();
    this.heartbeat.unref();
    this.metricsTimer.unref();
  }

  attach(server) {
    server.on('upgrade', (req, socket, head) => {
      socket.on('error', () => socket.destroy());
      this.#upgrade(req, socket, head).catch((err) => {
        this.log.error({ err }, 'websocket upgrade failed');
        reject(socket, 500, 'Internal server error');
      });
    });
  }

  /** Fans per match on this instance. */
  counts() {
    return Object.fromEntries([...this.rooms].map(([matchId, room]) => [matchId, room.size]));
  }

  clientCount(matchId) {
    return this.rooms.get(matchId)?.size ?? 0;
  }

  getMetrics() {
    return this.metrics.snapshot(this.counts());
  }

  async close() {
    clearInterval(this.heartbeat);
    clearInterval(this.metricsTimer);
    clearInterval(this.watchdog);
    this.unsubscribe();
    for (const ws of this.wss.clients) ws.close(1012, 'server restarting');
    await new Promise((resolve) => setTimeout(resolve, this.wss.clients.size ? 200 : 0));
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  async #upgrade(req, socket, head) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/ws') return reject(socket, 404, 'Not found');
    const matchId = url.searchParams.get('matchId');
    if (!matchId) return reject(socket, 400, 'matchId is required');
    const rawSince = url.searchParams.get('since');
    let since = null;
    if (rawSince !== null && rawSince !== '') {
      since = Number(rawSince);
      if (!/^\d+$/.test(rawSince) || since > MAX_SEQ) return reject(socket, 400, 'since must be an integer of 0 or more');
    }
    if (!(await getMatchRow(this.db, matchId))) return reject(socket, 404, 'Match not found');
    const user = await this.#identify(url.searchParams.get('token'));
    if (socket.destroyed) return undefined;
    this.wss.handleUpgrade(req, socket, head, (ws) => this.#connect(ws, { matchId, since, user }));
    return undefined;
  }

  /** A bad or expired token never blocks watching: the fan is simply anonymous. */
  async #identify(token) {
    if (!token) return null;
    let userId;
    try {
      userId = verifyToken(token);
    } catch {
      return null;
    }
    return findUserById(this.db, userId);
  }

  #connect(ws, { matchId, since, user }) {
    const client = { ws, matchId, user, lastSentSeq: since, buffering: true, queue: [], alive: true };
    this.metrics.connections += 1;
    if (!this.rooms.has(matchId)) this.rooms.set(matchId, new Set());
    this.rooms.get(matchId).add(client); // subscribed before any database read

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('message', (data) => {
      client.alive = true;
      this.#onMessage(client, data);
    });
    ws.on('error', () => ws.terminate());
    ws.on('close', () => this.#leave(client));
    ws.krikbuzzClient = client;

    this.#send(client, {
      type: 'hello',
      matchId,
      since,
      user: user ? { id: user.id, name: user.name } : null,
      serverTime: new Date().toISOString(),
    });
    this.#sync(client, true);
  }

  /** The only client message is an application ping, used to estimate clock offset and latency. */
  #onMessage(client, data) {
    let message;
    try {
      message = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (message?.type === 'ping') {
      const t = typeof message.t === 'number' ? message.t : null;
      this.#send(client, { type: 'pong', t, serverTime: new Date().toISOString() });
    }
  }

  #leave(client) {
    client.queue = [];
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (!room.size) this.rooms.delete(client.matchId);
  }

  /** Steps 2 and 3 above. Runs once on connect, and again if a live ball reveals a gap. */
  async #sync(client, initial) {
    try {
      const match = await getMatchRow(this.db, client.matchId);
      // A since ahead of the match means the history was wiped: start again from a snapshot.
      if (initial && client.lastSentSeq !== null && client.lastSentSeq > match.last_seq) client.lastSentSeq = null;

      if (client.lastSentSeq === null) {
        await this.#sendSnapshot(client, match);
      } else {
        await this.#replay(client, match);
        if (initial) {
          this.#send(client, { type: 'prediction_window', ...(await getPredictionWindow(this.db, match)) });
          this.#send(client, await this.#leaderboardMessage(match));
        }
      }
      while (client.queue.length && isOpen(client)) {
        const item = client.queue[0];
        if (item.message.type === 'ball' && item.message.seq > client.lastSentSeq + 1) {
          const before = client.lastSentSeq;
          await this.#replay(client, match);
          if (client.lastSentSeq === before) client.lastSentSeq = item.message.seq - 1; // not in the database either
          continue;
        }
        client.queue.shift();
        this.#deliver(client, item);
      }
      client.buffering = false; // same tick as the empty-queue check: nothing can slip in between
    } catch (err) {
      this.log.error({ err, matchId: client.matchId }, 'could not sync client');
      client.ws.close(1011, 'sync failed, reconnect'); // the client reconnects with its last seq
    }
  }

  async #replay(client, match) {
    let hasMore = true;
    let sent = 0;
    while (hasMore && isOpen(client)) {
      const page = await getBallsSince(this.db, client.matchId, client.lastSentSeq, REPLAY_PAGE);
      for (const item of await withScorecards(this.db, match, page.balls)) {
        this.#send(client, ballMessage(item));
        client.lastSentSeq = item.ball.seq;
        sent += 1;
      }
      hasMore = page.hasMore;
      if (hasMore) await drain(client.ws, this.maxBufferedBytes / 2);
    }
    if (sent) {
      this.metrics.replays += 1;
      this.metrics.ballsReplayed += sent;
    }
  }

  async #sendSnapshot(client, match) {
    const balls = match.game_no > 0 ? await getGameBalls(this.db, match.id, match.game_no) : [];
    const scorecard = computeScorecard(balls, { oversPerInnings: match.overs_per_innings, gameNo: match.game_no });
    const seq = balls.length ? balls[balls.length - 1].seq : match.last_seq;
    const [window, leaderboard] = await Promise.all([
      getPredictionWindow(this.db, match),
      this.#leaderboardMessage(match),
    ]);
    this.#send(client, {
      type: 'snapshot',
      seq,
      match: { ...toApiMatch(match, scorecard), lastSeq: seq },
      scorecard,
      balls: balls.slice(-SNAPSHOT_BALLS),
      predictionWindow: window,
      leaderboard: leaderboard.leaderboard,
    });
    client.lastSentSeq = seq;
  }

  async #leaderboardMessage(match) {
    return {
      type: 'leaderboard',
      matchId: match.id,
      gameNo: match.game_no,
      leaderboard: await getLeaderboard(this.db, match.id, match.game_no, LEADERBOARD_TOP),
    };
  }

  async #catchUpQuietRooms() {
    for (const [matchId, room] of this.rooms) {
      if (Date.now() - (this.lastBallAt.get(matchId) ?? 0) < QUIET_MS) continue;
      try {
        const match = await getMatchRow(this.db, matchId);
        for (const client of room) {
          if (client.buffering || client.lastSentSeq >= match.last_seq) continue;
          this.metrics.gapBackfills += 1;
          client.buffering = true;
          this.#sync(client, false);
        }
      } catch (err) {
        this.log.warn({ reason: err.message }, 'watchdog check failed');
      }
    }
  }

  #broadcast(matchId, message) {
    if (message.type === 'ball') this.lastBallAt.set(matchId, Date.now());
    const room = this.rooms.get(matchId);
    if (!room) return;
    const item = { message, text: JSON.stringify(message) }; // serialised once for everyone
    let onSent;
    if (message.type === 'ball' && message.storedAt) {
      // Fan-out time ends when the last live socket has taken the ball.
      let pending = 1;
      const storedAt = Date.parse(message.storedAt);
      const done = () => {
        pending -= 1;
        if (pending === 0) this.metrics.recordFanout(Math.max(0, Date.now() - storedAt));
      };
      onSent = () => {
        pending += 1;
        return done;
      };
      for (const client of room) this.#receive(client, item, onSent);
      done();
      return;
    }
    for (const client of room) this.#receive(client, item);
  }

  #receive(client, item, onSent) {
    if (client.buffering) {
      client.queue.push(item);
      return;
    }
    if (item.message.type === 'ball' && item.message.seq > client.lastSentSeq + 1) {
      this.metrics.gapBackfills += 1;
      client.buffering = true;
      client.queue.push(item);
      this.#sync(client, false);
      return;
    }
    this.#deliver(client, item, onSent);
  }

  #deliver(client, { message, text }, onSent) {
    if (message.type === 'ball') {
      if (message.seq <= client.lastSentSeq) return; // already sent by the replay
      client.lastSentSeq = message.seq;
    }
    const { ws } = client;
    if (ws.readyState !== WebSocket.OPEN) return;
    if (ws.bufferedAmount > this.maxBufferedBytes) {
      // Too far behind to catch up live. Dropping it protects everyone else; it can replay on reconnect.
      this.metrics.slowClientsClosed += 1;
      ws.terminate();
      return;
    }
    if (DROPPABLE.has(message.type) && ws.bufferedAmount > this.maxBufferedBytes / 4) {
      this.metrics.messagesDropped += 1;
      return;
    }
    ws.send(text, onSent ? onSent() : ignoreSendError);
  }

  #send(client, message) {
    if (isOpen(client)) client.ws.send(JSON.stringify(message), ignoreSendError);
  }

  #checkAlive() {
    for (const ws of this.wss.clients) {
      const client = ws.krikbuzzClient;
      if (!client) continue;
      if (!client.alive) {
        ws.terminate();
        continue;
      }
      client.alive = false;
      ws.ping(ignoreSendError);
    }
  }
}

const isOpen = (client) => client.ws.readyState === WebSocket.OPEN;
function ignoreSendError() {} // a failed send also closes the socket, which is handled there

/** Waits until a long replay has mostly left the process, so history is not piled up in memory. */
async function drain(ws, below) {
  const deadline = Date.now() + DRAIN_TIMEOUT_MS;
  while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount > below) {
    if (Date.now() > deadline) throw new Error('client is too slow to replay');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const STATUS_TEXT = { 400: 'Bad Request', 404: 'Not Found', 500: 'Internal Server Error' };
function reject(socket, status, error) {
  if (socket.destroyed) return;
  const body = JSON.stringify({ error });
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
  );
}
