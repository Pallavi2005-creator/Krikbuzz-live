# Krikbuzz Live

A real-time cricket match centre with AI. A ball simulator drives an always-live demo match
(`demo`), every delivery is stored with an increasing sequence number, and fans get each ball
over a WebSocket within a second.

> Build status: **Phases 1 to 3 of 4 done** (backend, realtime hub, predictions, chat, AI). The web
> app, scaling and deployment come in Phase 4.

## Project layout

```
backend/    Node.js 20+ (Express 5, ws, Postgres)
  src/config.js         environment settings
  src/app.js            Express app (routes, security headers, JSON errors)
  src/server.js         start-up: migrations, demo match, simulator, HTTP server
  src/db/               pool, SQL migration runner, seed, migrations/*.sql
  src/routes/           health, auth, matches
  src/services/         auth, match queries, scorecard (computeScorecard)
  src/middleware/       requireAuth, requireRole
  src/sim/              cricket engine, simulator (advisory-lock leader), persistence
  src/events/           in-process event bus from the simulator
  src/realtime/         WebSocket hub, broadcaster (Redis in Phase 4), match events, metrics
  src/llm/              LLM providers: fallback, timeouts, retries, quotas
  src/ai/               commentary, Ask the match, fact guard, AI moderation, innings summaries
  scripts/loadtest/     50-client load test and reconnect test
  tests/                unit, contract and simulator tests
frontend/   React + Vite (scaffold; built in Phase 4)
```

## Run locally

Requires Node.js 20 or newer. No Postgres install needed: `npm run db:local` runs a real
Postgres through the `embedded-postgres` npm package (data in `~/.krikbuzz-live/pgdata`).

```bash
cd backend
npm install
cp .env.example .env          # then set JWT_SECRET (32+ chars), ADMIN_EMAIL, ADMIN_PASSWORD
npm run db:local              # terminal 1: Postgres on port 54329 (first start takes ~15 s)
npm run seed                  # migrations + demo match + admin account
npm run dev                   # terminal 2: API on http://localhost:8080
```

To use Supabase or Neon instead, set `DATABASE_URL` to its connection string and `DATABASE_SSL=true`.

Frontend scaffold: `cd frontend && npm install && npm run dev` (http://localhost:5173, proxies `/api` and `/ws` to :8080).

## Tests

```bash
cd backend
npm test
```

The suite starts its own throwaway Postgres (or uses `TEST_DATABASE_URL`). It covers the
scorecard maths, engine invariants over hundreds of random games, every API contract, and the
live simulator (cadence, seq order, looping, restart, pause/reset, single leader), the WebSocket
hub (fan-out, replay under load, gap repair, heartbeats, slow clients), predictions and chat.
All LLM calls are mocked in tests. To check your real keys: set `LIVE_LLM=1` and run `npx vitest run tests/liveLlm`.

With the API running (for options, call the script directly, e.g. `node scripts/loadtest/index.js --url https://... --clients 50 --seconds 40`; PowerShell drops the `--` that `npm run` needs):

```bash
npm run loadtest        # 50 fans: every ball, in order, once, within 1 s
npm run reconnecttest   # drop for 10 s, reconnect, nothing missed or repeated
```

## API

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | `{ "status": "ok" }` |
| POST | `/api/auth/signup` | `{email, password, name}` -> 201 `{ token, user }`; duplicate email 409 |
| POST | `/api/auth/login` | `{email, password}` -> `{ token, user }`; wrong credentials 401 |
| GET | `/api/matches` | `{ matches: [...] }` with the live score |
| GET | `/api/matches/:id` | one match |
| GET | `/api/matches/:id/balls?since=<seq>&limit=<n>` | `{ balls, next, hasMore }`, every ball with seq > since, ascending (limit default 5000, max 10000) |
| GET | `/api/matches/:id/scorecard?game=<n>` | full scorecard of the current (or given) game |
| POST | `/api/matches/:id/simulate` | admin only: `{ action: start \| pause \| resume \| reset \| speed, msPerBall? }` (500-3000 ms) |
| POST | `/api/matches/:id/predictions` | auth: `{innings, over, bucket}`, bucket `0-5`, `6-10` or `11+`; 409 already predicted, 423 locked |
| GET | `/api/matches/:id/predictions/me?game=<n>` | auth: own predictions (`pending`, `scored` or `void`) |
| GET | `/api/matches/:id/predictions/window` | the over open for predictions now |
| GET | `/api/matches/:id/leaderboard?game=<n>` | `{rank, userId, name, points, correct, predictions}` for the current game |
| POST | `/api/matches/:id/chat` | auth: `{text}` (1-280 chars); 422 blocked (`reason`), 429 over 5 messages per 10 s (`Retry-After`) |
| GET | `/api/matches/:id/chat?limit=50` | recent messages, oldest first |
| POST | `/api/matches/:id/ask` | `{question}` -> `{answer, grounded, refused, facts, intent, source}`; 10 a minute per fan or IP (429) |
| GET | `/api/matches/:id/summary?game=<n>` | latest innings summaries, each with exactly 3 highlights |
| GET | `/api/metrics` | admin only: connected clients, fan-out times, replays, AI usage |

Auth: `Authorization: Bearer <token>` (JWT, HS256). Roles `fan` and `admin` are checked on the
server against the database; sign-ups are always fans; the admin comes from `ADMIN_EMAIL` /
`ADMIN_PASSWORD` via the seed (never through the API). Errors are JSON: `{ "error": "..." }`.

## WebSocket

`ws://localhost:8080/ws?matchId=demo&since=<last seq>&token=<jwt>` (`since` and `token` optional)

- With `since`: every ball after it, in order, then live balls. Reconnect with the last seq you saw.
- Without `since`: one `snapshot` (scorecard, recent balls, open over, leaderboard), then live balls.

| `type` | When |
|---|---|
| `hello` | on connect: who you are and the server time |
| `ball` | every delivery: `seq`, the ball fields, `scorecard` (score line after it); live ones also have `storedAt` |
| `prediction_window` | an over opens (`status: open`) or its first ball locks it (`locked`) |
| `leaderboard` | after each over is scored |
| `chat` | a fan's message |
| `commentary` | `seq`, `text`, `source`: a `template` line right after each ball, then maybe an `ai` line for the same `seq` that replaces it |
| `innings_end`, `match_end` | `innings_end` has `summary` and 3 `highlights`, and may come again with `updated: true` and AI wording. After a reconnect read `scorecard.status` on the replayed balls |
| `pong` | reply to `{ "type": "ping", "t": <ms> }` |

How gaps are avoided: the socket is subscribed first and live messages are queued, then missed balls
are read from Postgres and sent, then the queue is flushed without anything already sent. Balls are
committed before they are published, so none can fall between the two.

## Prediction rules

- Overs are numbered from 1, the same as `over` in the balls data (`overs: "4.2"` is during over 5).
- Any over that has not started can be predicted, once per fan. Its first ball locks it, even a wide.
- All runs in the over count, extras included: exact bucket 10 points, adjacent bucket 3, else 0.
- An over cut short because the innings ended is scored on the runs made; an over never bowled is `void`.
- Once a match ends, predictions are for the next game, which starts one ball later.

## AI

Everything works without a key (templates, rules and the blocklist). Keys go in `backend/.env`:
`GROQ_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`; `LLM_PROVIDERS` sets the order. A provider that
is rate-limited or down is skipped and the next one is tried. Free tiers are small (Groq: 10 calls a
minute, 100 a day per model), so commentary goes to Gemini first when its key is set, uses one call per over, only while a fan is watching, and at
most half of the quota; the rest is kept for Ask, moderation and summaries.

### How we stop the AI from inventing stats

1. **The AI never computes or recalls a stat.** For Ask the match, a question is matched to a fixed list
   of tools (rules first, the LLM only for wording the rules do not know, and its choice must be on the list).
2. **Our code computes the answer** from the stored balls, with the same scorecard function as the API,
   as facts plus a complete, correct sentence.
3. **The AI may only reword that sentence.** It is given the facts, not the fan's question, so a prompt
   injection cannot reach it.
4. **Every AI sentence is checked** (`src/ai/factGuard.js`). A number that is not in the facts, a true number
   with the wrong unit ("30 runs" for 30 balls), a name that is not in the facts, or a claim such as
   "century" or "career" throws the sentence away, and the computed one is used.
5. **What the balls cannot answer is refused**: ages, careers, other matches, weather, the future,
   unknown players. Lists of several people and numbers are never reworded, since two true numbers
   could be swapped.

Commentary has the same check against its own ball, plus three more: what it says happened must match (no
"six" on a four), batter and bowler must not be swapped, and every word must be on an approved list
(`src/ai/commentaryWords.js`) or come from that ball's data, so invented details such as shot names or
field positions cannot get through. The AI writes two versions of each line and the first that passes is used.
For Ask and summaries the check covers numbers, names and known claims; it does not judge adjectives.

### Chat moderation

Blocklist, then personal info (phone, email), then the LLM. Blocked messages get 422 with a reason.
**Trade-off:** the LLM step fails open. If it takes over 1.9 s or is unavailable, a message that passed the
first two is allowed and logged with `unmoderated: true`, so chat never stops because an API did.
Results for identical text are cached for an hour.

## How the demo match works

- `matches.last_seq` hands out the next `seq` inside the same transaction that inserts the ball,
  so seq is strictly increasing and never resets, even when the demo loops into a new game
  (`game_no` counts the games).
- Only one process bowls: the simulator holds a Postgres advisory lock for the match. Another
  instance waits and takes over if the leader dies.
- After a restart the leader replays the current game's stored balls through the engine to
  rebuild the exact state (batters, bowler, free hit, target) and carries on.
- Overs and run rates count legal balls only; wides and no-balls add runs and the over
  continues; a no-ball gives a free hit.
