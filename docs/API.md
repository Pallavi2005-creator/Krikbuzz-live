# API

All paths are on the same origin as the website. Contract tests for everything here:
`backend/contract/api.contract.js`.

## REST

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

`ws://<host>/ws?matchId=demo&since=<last seq>&token=<jwt>` (`since` and `token` optional)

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

A `ball` message carries the compact score line only (about 0.8 KB). A client that shows the full
scorecard starts from the `snapshot` and applies each ball (`frontend/src/lib/scorecard.js`), or reads
`GET /scorecard`. After an outage of Redis or of the bowling instance, missed balls arrive as normal
`ball` messages, without `storedAt`.

## Status codes

| Code | Meaning |
|---|---|
| 200, 201 | done, created |
| 400 | invalid input; `error` names the field |
| 401 | no token, or it is invalid or expired; wrong password on login |
| 403 | logged in, but not an admin |
| 404 | unknown match, game or path |
| 409 | email already used; over already predicted |
| 422 | chat message blocked; `reason` and `category` say why |
| 423 | predictions for that over are locked |
| 429 | too many requests; `Retry-After` header and `retryAfter` in seconds |
