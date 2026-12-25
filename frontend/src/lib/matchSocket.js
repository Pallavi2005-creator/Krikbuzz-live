/**
 * One WebSocket for one match that keeps itself connected: exponential backoff with jitter, resume
 * from the last seq, and a ping so a connection that died silently (phone changed network) is noticed.
 */
const BASE_MS = 500;
const MAX_MS = 15_000;
const PING_MS = 10_000;
const SILENT_MS = 25_000;

export const backoff = (attempt, random = Math.random) => {
  const full = Math.min(BASE_MS * 2 ** attempt, MAX_MS);
  return full / 2 + (random() * full) / 2; // jitter: thousands of fans must not return in one wave
};

export class MatchSocket {
  /**
   * @param {{ url: (since: number | null) => string, getSince: () => number | null,
   *   onMessage: (message: object) => void, onStatus: (status: 'connecting'|'live'|'reconnecting'|'offline') => void,
   *   WebSocketImpl?: typeof WebSocket }} options
   */
  constructor({ url, getSince, onMessage, onStatus, WebSocketImpl = globalThis.WebSocket }) {
    Object.assign(this, { url, getSince, onMessage, onStatus, WebSocketImpl });
    this.attempt = 0;
    this.everLive = false;
    this.online = () => this.retryNow();
    this.offline = () => {
      this.#drop();
      clearTimeout(this.timer);
      this.onStatus('offline');
    };
    this.visible = () => document.visibilityState === 'visible' && !this.ws && this.retryNow();
  }

  start() {
    window.addEventListener('online', this.online);
    window.addEventListener('offline', this.offline);
    document.addEventListener('visibilitychange', this.visible);
    if (navigator.onLine === false) this.onStatus('offline');
    else this.#connect();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    window.removeEventListener('online', this.online);
    window.removeEventListener('offline', this.offline);
    document.removeEventListener('visibilitychange', this.visible);
    this.#drop();
  }

  retryNow() {
    if (this.stopped) return;
    clearTimeout(this.timer);
    this.attempt = 0;
    this.#drop();
    this.#connect();
  }

  /** Forget the socket first, so its late events are ignored. */
  #drop() {
    clearInterval(this.pinger);
    const ws = this.ws;
    this.ws = null;
    if (ws) ws.close();
  }

  #connect() {
    this.onStatus(this.everLive ? 'reconnecting' : 'connecting');
    const ws = new this.WebSocketImpl(this.url(this.getSince()));
    this.ws = ws;
    let heardAt = Date.now();
    ws.onmessage = (event) => {
      if (ws !== this.ws) return;
      heardAt = Date.now();
      const message = JSON.parse(event.data);
      if (message.type === 'hello') {
        this.attempt = 0;
        this.everLive = true;
        this.onStatus('live');
      }
      this.onMessage(message);
    };
    ws.onclose = () => {
      if (ws !== this.ws) return;
      this.#drop();
      this.#retryLater();
    };
    this.pinger = setInterval(() => {
      if (Date.now() - heardAt > SILENT_MS) {
        this.#drop();
        this.#retryLater();
      } else if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
    }, PING_MS);
  }

  #retryLater() {
    if (navigator.onLine === false) {
      this.onStatus('offline');
      return;
    }
    this.onStatus('reconnecting');
    this.timer = setTimeout(() => this.#connect(), backoff(this.attempt));
    this.attempt += 1;
  }
}
