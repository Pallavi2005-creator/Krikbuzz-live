/**
 * complete(): one text completion from the first provider that can serve it.
 *   - fallback: providers are tried in order; one that is rate-limited, down or misconfigured is
 *     rested for a while so later calls skip it at once;
 *   - deadline: timeoutMs covers everything (queueing, retries, all providers);
 *   - retries: one per provider for network errors and 5xx, with jittered backoff;
 *   - quotas: at most maxConcurrent calls at a time, and per-provider minute and day ceilings.
 *     Background work (priority "low", i.e. commentary) may use only part of them, which keeps
 *     the rest for Ask, chat moderation and summaries.
 * It throws LlmUnavailable when nobody can answer. Every caller has a non-AI fallback.
 * Keys are only ever put in the Authorization header, and are stripped from logged errors.
 */
export class LlmUnavailable extends Error {}

const LOW_PRIORITY_SHARE = 0.5;
const ATTEMPT_TIMEOUT_MS = 6000;
const REASONING_ALLOWANCE = 600; // low-effort reasoning tokens count towards max_tokens
const DAY_MS = 24 * 60 * 60 * 1000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class LlmService {
  /**
   * @param {{ providers: object[], logger: any, fetch?: typeof fetch, maxConcurrent?: number, now?: () => number }} opts
   */
  constructor({ providers, logger, fetch: fetchImpl = globalThis.fetch, maxConcurrent = 3, now = Date.now }) {
    this.log = logger.child({ component: 'llm' });
    this.fetch = fetchImpl;
    this.now = now;
    this.maxConcurrent = maxConcurrent;
    this.active = 0;
    this.waiting = [];
    this.providers = providers.map((p) => ({ ...p, calls: [], restUntil: 0, ok: 0, failed: 0 }));
    this.stats = { requests: 0, unavailable: 0 };
  }

  get configured() {
    return this.providers.length > 0;
  }

  /** True if some provider could take a call of this priority right now. */
  isAvailable(priority = 'normal') {
    return this.providers.some((p) => this.#hasRoom(p, priority));
  }

  getMetrics() {
    return {
      ...this.stats,
      providers: this.providers.map((p) => ({
        name: p.name, model: p.model, ok: p.ok, failed: p.failed, usedToday: this.#recent(p, DAY_MS), dailyLimit: p.rpd, resting: p.restUntil > this.now(),
      })),
    };
  }

  /**
   * @param {{ system: string, user: string, json?: boolean, maxTokens?: number, timeoutMs?: number,
   *           temperature?: number, priority?: 'normal'|'low', prefer?: string, feature?: string }} req  prefer: provider to try first, if configured
   * @returns {Promise<string>}
   */
  async complete({ system, user, json = false, maxTokens = 200, timeoutMs = 5000, temperature = 0.7, priority = 'normal', prefer = null, feature = 'llm' }) {
    this.stats.requests += 1;
    const deadline = this.now() + timeoutMs;
    try {
      if (!this.isAvailable(priority)) throw new LlmUnavailable('no provider available');
      await this.#acquire(deadline, priority);
      try {
        return await this.#tryProviders({ system, user, json, maxTokens, temperature, priority, prefer, feature }, deadline);
      } finally {
        this.#releaseSlot();
      }
    } catch (err) {
      this.stats.unavailable += 1;
      throw err instanceof LlmUnavailable ? err : new LlmUnavailable(err.message);
    }
  }

  async #tryProviders(req, deadline) {
    const order = [...this.providers].sort((a, b) => (b.name === req.prefer) - (a.name === req.prefer));
    for (const p of order) {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const left = deadline - this.now();
        if (left < 100) throw new LlmUnavailable('deadline exceeded');
        if (!this.#hasRoom(p, req.priority)) break;
        p.calls.push(this.now());
        try {
          const text = await this.#request(p, req, Math.min(left, ATTEMPT_TIMEOUT_MS));
          p.ok += 1;
          return text;
        } catch (err) {
          p.failed += 1;
          this.log.warn({ provider: p.name, feature: req.feature, status: err.status, reason: this.#clean(p, err.message) }, 'llm call failed');
          if (!err.retryable) {
            if (err.restMs) p.restUntil = this.now() + err.restMs;
            break;
          }
          await sleep(Math.min(150 * 2 ** attempt + Math.random() * 100, Math.max(0, deadline - this.now())));
        }
      }
    }
    throw new LlmUnavailable('all providers failed');
  }

  async #request(p, { system, user, json, maxTokens, temperature }, timeoutMs) {
    const controller = new AbortController();
    let timer;
    // Raced as well as aborted, so a transport that ignores the signal still cannot hang us.
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(failure('timed out', { retryable: false }));
        controller.abort();
      }, timeoutMs);
    });
    try {
      return await Promise.race([timeout, this.#fetchText(p, { system, user, json, maxTokens, temperature }, controller.signal)]);
    } finally {
      clearTimeout(timer);
    }
  }

  async #fetchText(p, { system, user, json, maxTokens, temperature }, signal) {
    let res;
    try {
      res = await this.fetch(`${p.baseUrl}/chat/completions`, {
        method: 'POST',
        signal,
        headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` },
        body: JSON.stringify({
          model: p.model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          temperature,
          max_tokens: maxTokens + REASONING_ALLOWANCE,
          ...(json && p.jsonMode ? { response_format: { type: 'json_object' } } : {}),
          ...p.body,
        }),
      });
    } catch (err) {
      throw failure(err.message, { retryable: true });
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).slice(0, 200);
      const { status } = res;
      if (status === 429) {
        const seconds = Number(res.headers.get('retry-after'));
        throw failure(`rate limited: ${detail}`, { status, restMs: Math.min(Math.max(seconds * 1000 || 30_000, 1000), 60 * 60 * 1000) });
      }
      // A bad key, model or request will not fix itself: rest the provider for a while.
      if (status < 500) throw failure(detail, { status, restMs: 10 * 60 * 1000 });
      throw failure(detail, { status, retryable: true });
    }
    const data = await res.json().catch(() => null);
    const text = data?.choices?.[0]?.message?.content;
    if (typeof text !== 'string' || !text.trim()) throw failure('empty response', { retryable: true });
    return text.trim();
  }

  #clean(p, message) {
    return String(message).split(p.apiKey).join('[key]');
  }

  #recent(p, windowMs) {
    const since = this.now() - windowMs;
    let n = 0;
    for (let i = p.calls.length - 1; i >= 0 && p.calls[i] > since; i -= 1) n += 1;
    return n;
  }

  #hasRoom(p, priority) {
    if (p.restUntil > this.now()) return false;
    const share = priority === 'low' ? LOW_PRIORITY_SHARE : 1;
    while (p.calls.length && p.calls[0] <= this.now() - DAY_MS) p.calls.shift();
    return this.#recent(p, 60_000) < p.rpm * share && p.calls.length < p.rpd * share;
  }

  #acquire(deadline, priority) {
    if (this.active < this.maxConcurrent) {
      this.active += 1;
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, priority };
      waiter.timer = setTimeout(() => {
        this.waiting.splice(this.waiting.indexOf(waiter), 1);
        reject(new LlmUnavailable('too many calls in progress'));
      }, Math.max(0, deadline - this.now()));
      this.waiting.push(waiter);
    });
  }

  #releaseSlot() {
    const i = Math.max(0, this.waiting.findIndex((w) => w.priority !== 'low'));
    const [next] = this.waiting.splice(i, 1);
    if (!next) {
      this.active -= 1;
      return;
    }
    clearTimeout(next.timer);
    next.resolve(); // the slot passes straight to the next caller
  }
}

function failure(message, { status, retryable = false, restMs = 0 } = {}) {
  return Object.assign(new Error(message), { status, retryable, restMs });
}

/** On shutdown, give background AI work a moment to finish, but never wait for a hanging provider. */
export function settleSoon(promise, ms = 1000) {
  return Promise.race([promise, sleep(ms)]);
}

/** Parses a JSON object from model output, tolerating code fences or text around it. */
export function parseJsonObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}
