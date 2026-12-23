/** Realtime counters: connected clients per match and ball fan-out times (stored -> handed to every socket). */
export class RealtimeMetrics {
  constructor() {
    this.startedAt = Date.now();
    this.fanout = { balls: 0, totalMs: 0, maxMs: 0, lastMs: null, over1s: 0 };
    this.connections = 0;
    this.replays = 0;
    this.ballsReplayed = 0;
    this.gapBackfills = 0;
    this.slowClientsClosed = 0;
    this.messagesDropped = 0;
  }

  recordFanout(ms) {
    const f = this.fanout;
    f.balls += 1;
    f.totalMs += ms;
    f.maxMs = Math.max(f.maxMs, ms);
    f.lastMs = ms;
    if (ms > 1000) f.over1s += 1;
  }

  snapshot(clientsPerMatch) {
    const { balls, totalMs, maxMs, lastMs, over1s } = this.fanout;
    return {
      uptimeSeconds: Math.round((Date.now() - this.startedAt) / 1000),
      clients: clientsPerMatch,
      totalClients: Object.values(clientsPerMatch).reduce((a, b) => a + b, 0),
      fanout: { balls, avgMs: balls ? Math.round((totalMs * 100) / balls) / 100 : null, maxMs: balls ? maxMs : null, lastMs, over1s },
      connections: this.connections,
      replays: this.replays,
      ballsReplayed: this.ballsReplayed,
      gapBackfills: this.gapBackfills,
      slowClientsClosed: this.slowClientsClosed,
      messagesDropped: this.messagesDropped,
    };
  }
}
