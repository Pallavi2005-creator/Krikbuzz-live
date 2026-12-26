# Krikbuzz Live

A real-time cricket match centre for the browser. A simulated match never stops: every ball reaches
every fan within a second, fans predict overs, chat and climb a leaderboard, and AI writes commentary
and answers questions using only facts from the scorecard. Teams and players are fictional.

**Live link:** _add after deploying (see [docs/DEPLOY.md](docs/DEPLOY.md))_

[Architecture](docs/ARCHITECTURE.md) · [API](docs/API.md) · [Walkthrough answers](docs/WALKTHROUGH.md) · [Deployment](docs/DEPLOY.md)

## Features

| | Requirement | Where |
|---|---|---|
| M1 | Sign up, log in; fan and admin roles enforced on the server | `backend/src/services/authService.js`, `middleware/auth.js` |
| M2 | Every ball stored with a sequence number; correct scoreboard | `backend/src/sim`, `services/scorecard.js` |
| M3 | Every ball to every fan within 1 s; reconnect replays what was missed | `backend/src/realtime/hub.js`, `frontend/src/lib/matchSocket.js` |
| M4 | Over predictions: locking, one per over, 10 and 3 points, live leaderboard | `backend/src/services/predictionService.js` |
| M5 | Fan chat: 5 messages per 10 s, AI moderation | `backend/src/routes/chat.js`, `ai/moderationLlm.js` |
| M6 | AI commentary from ball data; Ask the match with refusals | `backend/src/ai/commentary.js`, `ask.js`, `factGuard.js` |
| M7 | Mobile layout; loading, empty and error states; keyboard and screen reader | `frontend/src` |
| G1 | Hub across 2 instances with Redis pub/sub | `backend/src/redis`, `docker-compose.yml`, `backend/tests/cluster.test.js` |
| G2 | AI innings summary with 3 highlights | `backend/src/ai/inningsSummary.js` |
| Bonus | Scorecard that works offline (PWA) | `frontend/src/sw.js`, `lib/storage.js`, `lib/matchStore.js` |

## Architecture

```mermaid
flowchart LR
  fans[Fans' browsers] -->|HTTPS and WebSocket| lb[Load balancer]
  lb --> a[Instance A: API, WebSocket hub, simulator leader]
  lb --> b[Instance B: API, WebSocket hub, simulator standby]
  a -->|store ball first| pg[(Postgres)]
  b -->|replay missed balls| pg
  a <-->|balls, commentary, chat, leaderboard| redis[(Redis pub/sub)]
  b <--> redis
  a --> llm[Groq, Gemini, OpenRouter]
```

Every instance is the same program and also serves the built website. The one holding the advisory
lock bowls: it stores a ball, then publishes it. Without `REDIS_URL` a single instance does everything
in one process. If Redis is down, fans on the bowling instance notice nothing, and the other instances
read new balls from Postgres every few seconds.

## Run locally

Requires Node.js 22 (20 or newer for the backend alone). Postgres needs no install: `db:local` runs a real one from npm.

```bash
cd backend && npm install
cp .env.example .env          # set JWT_SECRET (32+ characters), ADMIN_EMAIL, ADMIN_PASSWORD; AI keys are optional
npm run db:local              # terminal 1: Postgres on port 54329
npm start                     # terminal 2: API on http://localhost:8080
cd frontend && npm install
npm run dev                   # terminal 3: website on http://localhost:5173
```

After `npm run build` in `frontend`, the API serves the website itself on http://localhost:8080.

**Two instances with Docker:** `docker compose up --build`, then http://localhost:8088 (Postgres,
Redis, two API instances and nginx). Stop one with `docker compose stop api1`: the other keeps bowling.

## Environment variables

Every variable is explained in [`backend/.env.example`](backend/.env.example) and
[`frontend/.env.example`](frontend/.env.example). Required: `DATABASE_URL` and `JWT_SECRET`. Hosted
Postgres also needs `DATABASE_SSL=true`. Secrets are never committed.

## Tests

```bash
cd backend
npm run lint && npm test      # rules, scorecard, API, realtime, AI (mocked), and two real server processes sharing Redis
CONTRACT_URL=http://localhost:8080 npm run test:contract   # against any running or deployed server
cd ../frontend
npm run lint && npm test      # reconnect, de-duplication, scorecard, screens
npm run build && npm run test:e2e   # phone and desktop browser, accessibility scan, offline and replay
```

`npm test` starts its own Postgres and a small Redis stand-in; set `TEST_DATABASE_URL` and
`TEST_REDIS_URL` to use real ones, as CI does. In PowerShell set variables first: `$env:CONTRACT_URL = "https://..."`.
`LIVE_LLM=1 npx vitest run tests/liveLlm` checks your real AI keys.

Load and reconnect tests, from `backend` (they work against a deployed address too):

```bash
node scripts/loadtest/index.js --url http://localhost:8080 --clients 50 --seconds 40
node scripts/loadtest/reconnect.js --url http://localhost:8080
```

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
