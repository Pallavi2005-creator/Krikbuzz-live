# Architecture

Krikbuzz Live is a web application with one backend program, one database and one website. A simulated
match plays forever. Each ball is stored first and then sent to every fan over a WebSocket.

Contents: [Overview](#1-overview) · [Parts](#2-parts) · [Life of a ball](#3-life-of-a-ball) ·
[Reconnecting](#4-reconnecting) · [Data model](#5-data-model) · [Predictions](#6-predictions) ·
[Chat](#7-chat) · [AI](#8-ai) · [Website](#9-website) · [Two instances](#10-two-instances) ·
[When something fails](#11-when-something-fails) · [Security](#12-security) · [Deployment](#13-deployment) ·
[Tests](#14-tests) · [Limits](#15-limits)

## 1. Overview

```mermaid
flowchart LR
  browser["Browser<br/>React website"] -->|"HTTPS: REST API"| api
  browser <-->|"WebSocket: live balls"| hub

  subgraph server["Backend instance (Node.js)"]
    api["API<br/>Express"]
    hub["WebSocket hub"]
    sim["Ball simulator"]
    events["Match events<br/>scoring, leaderboard, summaries"]
    ai["AI services<br/>commentary, Ask, moderation"]
    sim --> events
    sim --> ai
    events --> hub
    ai --> hub
    api -->|chat| hub
  end

  sim -->|store first| pg[("PostgreSQL")]
  api --> pg
  events --> pg
  hub -->|replay missed balls| pg
  ai --> llm["Groq, Gemini,<br/>OpenRouter"]
  hub <-.->|"optional: other instances"| redis[("Redis")]
```

Three rules shape the design:

1. **Store, then send.** A ball is committed to PostgreSQL before any fan sees it, so a fan who was away
   can always get it from there.
2. **The live feed never waits for AI.** Every AI feature has an answer that works without AI.
3. **Our code calculates, AI only words it.** No number shown to a fan comes from a language model.

| Layer | Technology |
|---|---|
| Website | React 19, React Router, Vite, plain CSS, a hand-written service worker |
| Backend | Node.js 22, Express 5, `ws`, zod for input checks, pino for logs |
| Database | PostgreSQL |
| Between instances | Redis pub/sub (optional) |
| AI | Groq, Gemini and OpenRouter through one interface |
| Tests | Vitest, Testing Library, Playwright, axe |

## 2. Parts

```
backend/src
  server.js      starts everything and connects the parts
  app.js         Express app: security headers, routes, errors
  routes/        one file per group of endpoints
  services/      match, scorecard, auth, predictions, chat, moderation, rate limit, clean-up
  sim/           cricket rules, ball generator, simulator loop, storing a ball
  realtime/      WebSocket hub, match events, metrics
  redis/         shared broadcaster, rate limiter and cache for several instances
  ai/            commentary, Ask the match, summaries, moderation, fact checks
  llm/           provider list, fallback, quotas and timeouts
  db/            connection pool, migrations, admin seed

frontend/src
  pages/         match list, match centre, login and sign-up
  components/    scoreboard, feed, scorecard, predictions, leaderboard, chat, Ask, admin
  lib/           API client, WebSocket client, match state, scorecard, browser storage
  sw.js          service worker for offline use
```

Endpoints, WebSocket messages and status codes are listed in [API.md](API.md).

**The simulator** (`sim/`) bowls one ball every 2.5 seconds by default. `engine.js` holds the cricket rules as plain
functions, so they can be tested without a server: wides and no-balls do not count as legal balls, a no-ball gives a
free hit, and an innings ends at 20 overs, 10 wickets or when the target is reached. After a restart it replays the
current game's stored balls to rebuild the exact state, then carries on.

**The scorecard** is always calculated from the stored balls (`services/scorecard.js`). It is never edited by hand, so it
cannot disagree with the feed.

## 3. Life of a ball

```mermaid
sequenceDiagram
  participant S as Simulator
  participant P as PostgreSQL
  participant H as WebSocket hub
  participant F as Fans
  participant C as Commentary
  participant L as AI provider

  S->>P: one transaction: last_seq + 1, update match, insert ball
  P-->>S: committed
  S->>H: ball
  H->>F: ball with its seq
  S->>C: same ball
  C->>P: store template line
  C->>F: commentary (template)
  Note over C,L: when the over ends, if someone is watching
  C->>L: all balls of the over, in one call
  L-->>C: two versions of each line
  C->>C: check facts and words
  C->>P: store the accepted lines
  C->>F: commentary (ai) replaces the template line
```

- `seq` comes from `matches.last_seq` in the same transaction that inserts the ball. It only goes up, has no gaps, and does
  not restart when a new game begins (`game_no` counts the games).
- A `ball` message is about 0.8 KB: the ball and a short score line. The website updates its full scorecard from it. If its
  totals ever disagree with the score line, it reloads the scorecard from the API.
- The message is turned into text once and that text is sent to every fan.

## 4. Reconnecting

The browser remembers the last `seq` it showed and reconnects with `?since=<seq>`.

```mermaid
sequenceDiagram
  participant F as Returning fan
  participant H as Hub
  participant P as PostgreSQL

  F->>H: connect, since=120
  H->>H: 1. subscribe the fan, hold live balls in a queue
  H->>P: 2. read balls with seq > 120
  P-->>H: 121 to 125
  H->>F: 121, 122, 123, 124, 125
  Note over H: ball 126 arrived meanwhile and is in the queue
  H->>F: 3. flush the queue: 126, skipping anything already sent
  H->>F: live from here
```

Subscribing **before** reading is what closes the gap: a ball bowled during the replay is in the database, in the queue or
in both, never in neither. The hub tracks the last `seq` sent to each fan and drops repeats, and the browser does the same.

More protection:

- A live ball that arrives with a gap before it triggers another read from PostgreSQL.
- If no ball arrives for 4 seconds, the hub checks PostgreSQL for balls nobody announced.
- The browser waits 0.5 s, 1 s, 2 s and so on up to 15 s between attempts, with a random part, so fans do not all return at once.
- A connection that died silently is found by pings in both directions.
- A client that cannot keep up is disconnected and replays later, so one slow phone does not delay everyone else.
- After more than 10 minutes away, the browser asks for a fresh snapshot instead of a long replay.

## 5. Data model

```mermaid
erDiagram
  matches ||--o{ balls : has
  matches ||--o{ predictions : has
  matches ||--o{ chat_messages : has
  matches ||--o{ innings_summaries : has
  users ||--o{ predictions : makes
  users ||--o{ chat_messages : writes

  users {
    uuid id PK
    text email UK
    text password_hash
    text name
    text role "fan or admin"
  }
  matches {
    text id PK "demo"
    int game_no
    int last_seq
    text status
    text sim_state
    int ms_per_ball
  }
  balls {
    text match_id PK
    int seq PK
    int game_no
    int innings
    int over_no
    bool legal
    int runs_bat
    int extras
    bool is_wicket
    text commentary
  }
  predictions {
    bigint id PK
    text match_id FK
    uuid user_id FK
    int over_no
    text bucket
    int points
  }
  chat_messages {
    bigint id PK
    text match_id FK
    uuid user_id FK
    text text
  }
  innings_summaries {
    text match_id PK
    int game_no PK
    int innings PK
    text summary
    json highlights "exactly 3"
  }
```

The diagram shows the main columns; the full schema is in `backend/src/db/migrations`. The database itself enforces the
important rules: one ball per `(match_id, seq)`, one prediction per fan per over, valid roles and buckets, and exactly three
highlights.

The match never stops, so when a game starts, the balls, predictions and summaries of all but the newest 200 games are
deleted (`services/retention.js`). Users and chat messages are kept.

## 6. Predictions

- An over can be predicted until its first ball is bowled, even if that ball is a wide.
- **Locking.** Storing a prediction takes a shared lock on the match row, and storing a ball updates that same row. The two
  can therefore never overlap: whichever commits first wins, and a late prediction gets 423.
- **No doubles.** A unique constraint covers match, fan, game, innings and over. A second try gets 409, even if two requests
  arrive at the same moment.
- **Scoring.** After the over: 10 points for the right bucket, 3 for the one next to it, 0 otherwise. Extras count. Only
  unscored predictions are updated, so scoring can safely run again, and overs missed during a crash are scored later.
- The new leaderboard is then sent to every fan.

## 7. Chat

A message passes these steps in order: login (401), text length (400), rate limit of 5 per 10 seconds (429), moderation (422),
store, send to everyone.

Moderation has three checks, and the first block stops the message:

1. **Blocklist** in English and Hinglish. It sees through disguises such as `sh1t`, `f**k` and `f u c k`.
2. **Personal information**: phone numbers and email addresses.
3. **AI**, for what word lists miss. Verdicts on the same text are reused for an hour.

If the AI takes longer than 1.9 seconds or is unavailable, a message that passed the first two checks is allowed and logged as
unmoderated. This is a deliberate choice: chat should not stop because an outside service did.

## 8. AI

All calls go through `llm/llmService.js`. It tries the providers in order, rests one that is failing or over its limit, sets a
time limit on every call, and keeps within free quotas. Commentary may use at most half of the quota, which leaves the rest
for Ask, moderation and summaries. With no key at all, templates and rules do everything.

| Feature | What our code does | What the AI does | Without AI |
|---|---|---|---|
| Commentary | Describes the ball from its data | Writes livelier lines, one call per over | Template line |
| Ask the match | Calculates the answer from stored balls | Sorts unusual questions, rewords the answer | Our own sentence |
| Innings summary | Picks and calculates 3 highlights | Rewords them | Template summary |
| Chat moderation | Blocklist and personal information | Judges the message | First two checks only |

**Ask the match**

```mermaid
flowchart TD
  q[Question] --> c{"Matches a tool on our list?<br/>rules first, then AI"}
  c -->|no| r["Refuse, and suggest<br/>what can be asked"]
  c -->|yes| t["Our code calculates facts<br/>and a complete sentence"]
  t --> p["AI rewords the sentence<br/>it sees the facts, not the question"]
  p --> g{"Every number, unit, name<br/>and claim is in the facts?"}
  g -->|yes| a1[Send the AI wording]
  g -->|no, late or down| a2[Send our own sentence]
```

The AI that writes the answer never sees the fan's question, so hidden instructions in it cannot reach that step. The AI that
sorts questions does see it, but can only choose a tool from the fixed list.

**Commentary** is checked harder. The line must describe what really happened, must not swap batter and bowler, and may only use
words from an approved list or from that ball's data. This stops invented details such as shot names.

## 9. Website

```mermaid
flowchart LR
  ws["matchSocket.js<br/>connects, retries"] --> store["matchStore.js"]
  store --> reduce["matchState.js<br/>applies each message once"]
  reduce --> screens["React components"]
  store <--> idb[("IndexedDB<br/>last scorecard")]
  sw["Service worker"] --> cache[("Cache<br/>website files")]
```

- **Live state.** All messages go through one function (`reduce`) that ignores any ball it has already applied. A long replay is
  drawn in a few updates instead of one per ball.
- **Layout.** From 900 px wide there is a main column (Live, Scorecard, Ask) and a side column (predictions, leaderboard, chat).
  On a phone the same parts are five tabs.
- **Offline.** The service worker keeps the website's files, and IndexedDB keeps the last scorecard with its time. Without a
  network the scorecard still opens and says how old it is. Balls missed meanwhile arrive on reconnecting.
- **Accessibility.** Everything works by keyboard, tables and tabs have proper labels, and wickets, scores and connection changes
  are announced to screen readers without reading out every message. Light and dark themes follow the device.

## 10. Two instances

With `REDIS_URL` set, several copies of the backend act as one. Any fan can connect to any copy.

```mermaid
flowchart TB
  fans[Fans] --> nginx["nginx load balancer"]
  nginx --> a["Instance A<br/>bowls the match"]
  nginx --> b["Instance B<br/>ready to take over"]
  a --> pg[("PostgreSQL")]
  b --> pg
  a <-->|"pub/sub: balls, commentary, chat, leaderboard"| redis[("Redis")]
  b <--> redis
```

- **Only one bowls.** The simulator holds a PostgreSQL advisory lock. The others try for it every second, so when that instance
  stops, another takes over and continues from the same ball.
- **Redis carries messages**, and also the shared rate limits, the moderation cache and the number of fans on each instance.
- The bowling instance sends to its own fans directly, without going through Redis.
- Admin controls are columns on the match row, so pause and speed work whichever instance receives the request.

## 11. When something fails

| Failure | What happens |
|---|---|
| A fan loses network | The last scorecard stays visible; missed balls arrive on reconnecting |
| The bowling instance stops | Another instance takes the lock; its fans reconnect elsewhere and replay |
| Redis is down | Fans on the bowling instance notice nothing; the others are caught up from PostgreSQL every few seconds. Chat and leaderboard updates reach only fans on the same instance, and rate limits are counted per instance |
| PostgreSQL is down | Play pauses, because a ball that cannot be stored is not sent. It resumes when the database is back |
| An AI provider is slow, down or out of quota | The next provider is tried, then templates and rules are used |
| The backend restarts | State is rebuilt from the stored balls, and unscored overs are scored |

## 12. Security

- Passwords are hashed with bcrypt. Login returns a signed token (JWT) that lasts 7 days.
- Sign-up always creates a fan. The admin account comes only from server settings.
- The role is read from the database on each request, not trusted from the token.
- Input is checked with zod, SQL uses parameters, and login, chat and Ask have rate limits.
- Helmet sets security headers. Other websites can call the API only if listed in `CORS_ORIGINS`.
- Secrets are environment variables. `.env` files are ignored by git, and API keys are removed from logged errors.

## 13. Deployment

One Docker image holds the backend and the built website, so a single service is a complete site.

| Setup | Contents |
|---|---|
| Local | Backend, website and a local PostgreSQL, no Docker needed |
| `docker compose up` | nginx, two instances, PostgreSQL and Redis |
| Free hosting | Render (backend and website), Supabase (PostgreSQL), and optionally Vercel for the website |

Steps are in [DEPLOY.md](DEPLOY.md). Tables are created automatically at the first start.

## 14. Tests

| Kind | What it proves |
|---|---|
| Unit | Cricket rules, scorecard, prediction points, fact checks |
| Integration | API, WebSocket replay, restarts and AI fallbacks against a real PostgreSQL |
| Two processes | Messages cross instances, and the second takes over when the first dies |
| Contract | The required API, against any running address |
| Browser | A fan's whole visit on phone and desktop, offline use, accessibility scan |
| Load and reconnect | 50 clients get every ball within 1 second; missed balls are replayed in order |

GitHub Actions runs all of these on every push, including the load test against two instances behind nginx.

## 15. Limits

- The load test covers 50 fans. What would break first at 100,000 is explained in [WALKTHROUGH.md](WALKTHROUGH.md); that part is
  reasoning, not measurement.
- There is one match, `demo`, and it is simulated. Teams and players are fictional.
- Of the three bonus ideas in the brief, the offline scorecard is built. Push notifications for wickets and voice questions are not.
- Free AI quotas are small, so on a busy day some commentary stays as template lines.
