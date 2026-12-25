/**
 * Broadcaster shared by all instances through one Redis channel, with the same publish/subscribe
 * contract as the in-process one. Messages reach local fans directly and other instances through
 * Redis, so a Redis outage never affects fans on the instance that is bowling; fans elsewhere are
 * caught up from Postgres by the hub's watchdog.
 *
 * It also counts viewers across instances, because the instance that bowls (and writes AI
 * commentary only while someone watches) may not be the one the fans are connected to.
 */
import { randomUUID } from 'node:crypto';
import { createBroadcaster } from '../realtime/broadcaster.js';

const CHANNEL = 'krikbuzz:events';
const PRESENCE_MS = 5000;

export function createRedisBroadcaster({ redis, logger, instanceId = randomUUID(), localCounts = () => ({}) }) {
  const log = logger.child({ component: 'broadcaster' });
  const local = createBroadcaster();
  const others = new Map(); // instanceId -> { at, counts }

  const send = (payload) => redis.commands.publish(CHANNEL, JSON.stringify({ from: instanceId, ...payload })).catch((err) => {
    log.debug({ reason: err.message }, 'publish failed');
  });

  redis.subscriber.on('message', (_channel, raw) => {
    let event;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (event.from === instanceId) return;
    if (event.presence) others.set(event.from, { at: Date.now(), counts: event.presence });
    else if (event.matchId) local.publish(event.matchId, event.message);
  });
  redis.subscriber.subscribe(CHANNEL).catch((err) => log.error({ reason: err.message }, 'subscribe failed'));

  const announce = () => send({ presence: localCounts() });
  const timer = setInterval(announce, PRESENCE_MS);
  timer.unref();

  return {
    publish(matchId, message) {
      local.publish(matchId, message);
      send({ matchId, message });
    },
    subscribe: local.subscribe,
    /** Fans on the other instances, from their latest announcements. */
    remoteViewers(matchId) {
      const fresh = Date.now() - 3 * PRESENCE_MS;
      let n = 0;
      for (const { at, counts } of others.values()) if (at > fresh) n += counts[matchId] ?? 0;
      return n;
    },
    close() {
      clearInterval(timer);
    },
  };
}
