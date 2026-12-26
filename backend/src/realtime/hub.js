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
 *
 * Fans often join together (start of a match, after an outage), so the reads of step 2 are shared:
 * fifty fans with the same since cost the same few queries as one. See #shared().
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
/** How long a finished read may serve other joining fans, if nothing is broadcast meanwhile. */
const SHARE_MS = 1000;
const MAX_SHARED = 100;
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
    this.reads = new Map(); // matchId -> Map(key -> promise), see #shared()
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
    if (!(await this.#matchRow(matchId))) return reject(socket, 404, 'Match not found');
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
      let match = await this.#matchRow(client.matchId);
      if (initial && client.lastSentSeq > match.last_seq) {
        match = await getMatchRow(this.db, client.matchId); // the shared row may be a moment old
        // A since ahead of the match means the history was wiped: start again from a snapshot.
        if (client.lastSentSeq > match.last_seq) client.lastSentSeq = null;
      }

      if (client.lastSentSeq === null) {
        await this.#sendSnapshot(client, match);
      } else {
        const extras = initial ? this.#shared(match.id, 'extras', () => this.#extras(match)) : null;
        extras?.catch(() => {}); // awaited below; the replay may fail first
        await this.#replay(client, match);
        for (const text of (await extras) ?? []) this.#sendText(client, text);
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
      const since = client.lastSentSeq;
      const page = await this.#shared(match.id, `since:${since}`, async () => {
        const { balls, hasMore: more } = await getBallsSince(this.db, match.id, since, REPLAY_PAGE);
        const items = await withScorecards(this.db, match, balls);
        return { hasMore: more, balls: items.map((item) => ({ seq: item.ball.seq, text: JSON.stringify(ballMessage(item)) })) };
      });
      for (const { seq, text } of page.balls) {
        this.#sendText(client, text);
        client.lastSentSeq = seq;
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
    const { seq, text } = await this.#shared(match.id, 'snapshot', () => this.#snapshot(match));
    this.#sendText(client, text);
    client.lastSentSeq = seq;
  }

  async #snapshot(match) {
    const balls = match.game_no > 0 ? await getGameBalls(this.db, match.id, match.game_no) : [];
    const scorecard = computeScorecard(balls, { oversPerInnings: match.overs_per_innings, gameNo: match.game_no });
    const seq = balls.length ? balls[balls.length - 1].seq : match.last_seq;
    const [window, leaderboard] = await Promise.all([
      getPredictionWindow(this.db, match),
      this.#leaderboardMessage(match),
    ]);
    const text = JSON.stringify({
      type: 'snapshot',
      seq,
      match: { ...toApiMatch(match, scorecard), lastSeq: seq },
      scorecard,
      balls: balls.slice(-SNAPSHOT_BALLS),
      predictionWindow: window,
      leaderboard: leaderboard.leaderboard,
    });
    return { seq, text };
  }

  /** What a reconnecting fan gets after the missed balls: the open over and the leaderboard. */
  async #extras(match) {
    const [window, leaderboard] = await Promise.all([getPredictionWindow(this.db, match), this.#leaderboardMessage(match)]);
    return [JSON.stringify({ type: 'prediction_window', ...window }), JSON.stringify(leaderboard)];
  }

  #matchRow(matchId) {
    return this.#shared(matchId, 'match', () => getMatchRow(this.db, matchId));
  }

  /**
   * One database read for all fans who need the same thing at the same moment. Any broadcast that
   * could make a read out of date forgets it (see #broadcast), so whoever shares a read was already
   * subscribed when the next change came, and has that change in their queue: exactly the guarantee
   * they would have with a read of their own.
   */
  #shared(matchId, key, load) {
    if (!this.reads.has(matchId)) this.reads.set(matchId, new Map());
    const reads = this.reads.get(matchId);
    if (reads.has(key)) return reads.get(key);
    const read = load();
    if (reads.size >= MAX_SHARED) return read;
    reads.set(key, read);
    const forget = () => {
      if (reads.get(key) === read) reads.delete(key);
      if (!reads.size && this.reads.get(matchId) === reads) this.reads.delete(matchId);
    };
    read.then(() => setTimeout(forget, SHARE_MS).unref(), forget);
    return read;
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
    if (message.type !== 'chat') this.reads.delete(matchId); // chat is in none of the shared reads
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
    this.#sendText(client, JSON.stringify(message));
  }

  #sendText(client, text) {
    if (isOpen(client)) client.ws.send(text, ignoreSendError);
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
