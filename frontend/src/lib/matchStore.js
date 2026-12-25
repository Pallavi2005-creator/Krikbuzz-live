/** Ties one match together: socket -> reducer -> React, plus the offline copy of the scorecard. */
import { api } from './api.js';
import { socketUrl } from './config.js';
import { MatchSocket } from './matchSocket.js';
import { initialState, reduce } from './matchState.js';
import { local, offline } from './storage.js';

/** After a longer absence a fresh snapshot is quicker than replaying every ball. */
export const RESUME_WITHIN_MS = 10 * 60_000;
const RENDER_MS = 50; // a replay of 200 balls is a few renders, not 200
const SAVE_MS = 2000;
const seqKey = (id) => `kb:lastSeq:${id}`;
const cacheKey = (id) => `match:v1:${id}`; // raise the version when the saved shape changes

export class MatchStore {
  constructor(matchId, { WebSocketImpl } = {}) {
    this.matchId = matchId;
    this.state = { ...initialState, status: 'connecting', updatedAt: null, error: null };
    this.listeners = new Set();
    this.socket = new MatchSocket({
      WebSocketImpl,
      url: (since) => socketUrl(matchId, since),
      getSince: () => this.#since(),
      onMessage: (m) => this.#receive(m),
      onStatus: (status) => this.#onStatus(status),
    });
  }

  subscribe = (listener) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getState = () => this.state;

  async start() {
    this.flush = () => document.visibilityState === 'hidden' && this.#save();
    document.addEventListener('visibilitychange', this.flush);
    const saved = await offline.get(cacheKey(this.matchId));
    if (this.stopped) return;
    if (Array.isArray(saved?.scorecard?.innings) && Array.isArray(saved.data?.balls)) {
      this.current = { ...this.#latest(), ...saved.data, scorecard: saved.scorecard, updatedAt: saved.updatedAt };
      this.#render();
    }
    this.socket.start();
  }

  stop() {
    this.stopped = true;
    document.removeEventListener('visibilitychange', this.flush);
    clearTimeout(this.renderTimer);
    this.socket.stop();
    this.#save();
  }

  retry = () => this.socket.retryNow();

  dispatch = (message) => {
    this.current = { ...this.#latest(), ...reduce(this.#latest(), message) };
    this.renderTimer ??= setTimeout(() => this.#render(), RENDER_MS);
  };

  #latest() {
    return this.current ?? this.state;
  }

  #set(patch) {
    this.current = { ...this.#latest(), ...patch };
    this.#render();
  }

  #render() {
    clearTimeout(this.renderTimer);
    this.renderTimer = null;
    this.state = this.#latest();
    this.listeners.forEach((l) => l());
  }

  /** The last seq we both saw and still show; null asks the server for a snapshot. */
  #since() {
    const { lastSeq, updatedAt, scorecard } = this.#latest();
    if (lastSeq === null || !scorecard || Date.now() - updatedAt > RESUME_WITHIN_MS) return null;
    return Math.min(lastSeq, local.get(seqKey(this.matchId)) ?? lastSeq);
  }

  #receive(message) {
    this.dispatch(message);
    if (message.type !== 'ball' && message.type !== 'snapshot') return;
    if (this.current.needsScorecard) this.#reloadScorecard();
    this.current.updatedAt = Date.now();
    local.set(seqKey(this.matchId), this.current.lastSeq);
    this.saveTimer ??= setTimeout(() => this.#save(), SAVE_MS);
  }

  #reloadScorecard() {
    this.reloading ??= api(`/matches/${encodeURIComponent(this.matchId)}/scorecard`)
      .then(({ scorecard }) => this.dispatch({ type: 'scorecard', scorecard }), () => {})
      .finally(() => { this.reloading = null; });
  }

  #save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const { scorecard, match, balls, lastSeq, window, summary, updatedAt } = this.#latest();
    if (scorecard) offline.set(cacheKey(this.matchId), { scorecard, updatedAt, data: { match, balls, lastSeq, window, summary } });
  }

  #onStatus(status) {
    this.#set({ status, ...(status === 'live' ? { error: null } : {}) });
    if (status === 'live') this.#loadExtras();
    else if (status === 'reconnecting' && !this.#latest().scorecard) this.#explain();
  }

  /** Not pushed on connect: earlier chat and the latest innings summary. */
  #loadExtras() {
    const path = `/matches/${encodeURIComponent(this.matchId)}`;
    api(`${path}/chat`).then(({ messages }) => this.dispatch({ type: 'chat_history', messages }), () => {});
    api(`${path}/summary`).then(({ summaries }) => summaries[0] && this.dispatch({ type: 'innings_end', ...summaries[0] }), () => {});
    api(path).then(({ match }) => this.dispatch({ type: 'match', match }), () => {});
  }

  /** Browsers hide why a WebSocket was refused, so ask over HTTP. */
  #explain() {
    api(`/matches/${encodeURIComponent(this.matchId)}`).catch((err) => {
      if (this.stopped || this.#latest().scorecard) return;
      if (err.status === 404) this.socket.stop();
      this.#set({ error: err });
    });
  }
}
