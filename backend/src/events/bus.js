/**
 * In-process domain events from the simulator: 'ball', 'game_start', 'over_end', 'innings_end',
 * 'match_end'. They fire only on the instance that is bowling; realtime/matchEvents.js turns
 * them into client messages on the broadcaster, which is the part Phase 4 puts on Redis.
 */
import { EventEmitter } from 'node:events';

export function createBus() {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  return bus;
}
