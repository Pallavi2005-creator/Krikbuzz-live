/**
 * Delivers client messages to every WebSocket hub that should see them. This version is
 * in-process; Phase 4 adds a Redis one with the same two methods, so messages published on
 * one instance reach fans connected to another.
 */
export function createBroadcaster() {
  const listeners = new Set();
  return {
    /** @param {string} matchId @param {{ type: string }} message JSON-serialisable */
    publish(matchId, message) {
      for (const listener of listeners) listener(matchId, message);
    },
    /** @returns {() => void} unsubscribe */
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
