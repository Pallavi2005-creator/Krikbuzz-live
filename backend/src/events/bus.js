/**
 * In-process event bus between the simulator and its consumers (the WebSocket hub in Phase 2).
 * Events: 'ball', 'game_start', 'over_end', 'innings_end', 'match_end'.
 * Phase 4 swaps this for Redis pub/sub so several instances share one stream.
 */
import { EventEmitter } from 'node:events';

export function createBus() {
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  return bus;
}
