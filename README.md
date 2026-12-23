# Krikbuzz Live

A real-time cricket match centre with AI. A ball simulator drives an always-live demo match
(`demo`), every delivery is stored with an increasing sequence number, and fans get each ball
over a WebSocket within a second.

> Build status: **Phases 1 and 2 of 4 done** (backend, realtime hub, predictions, chat). AI comes
> in Phase 3, the web app, scaling and deployment in Phase 4.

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

With the API running (add `-- --url https://...` to test a deployed server):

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
| GET | `/api/metrics` | admin only: connected clients, fan-out times, replays |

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
| `innings_end`, `match_end` | sent live; after a reconnect read `scorecard.status` on the replayed balls |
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
