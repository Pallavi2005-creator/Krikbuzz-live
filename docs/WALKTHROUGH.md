# Walkthrough answers

## 1. How does a reconnecting fan get the balls they missed?

Every ball of a match has a sequence number, `seq`, that only goes up and never restarts. The number is
handed out in the same transaction that stores the ball, and a ball is published only after it is stored.

1. The browser remembers the last `seq` it showed, in memory and in `localStorage`.
2. When the connection drops it retries after about 0.5, 1, 2, 4… up to 15 seconds, with a random part so
   thousands of fans do not come back in the same instant. It sends `?since=<last seq>`.
3. The server, in this order:
   1. **subscribes** the fan to live balls, but queues them;
   2. **replays** every ball with `seq > since` from Postgres;
   3. **flushes** the queue, skipping anything the replay already sent.
4. The browser also ignores any `seq` it has already shown.

Subscribing before reading is the important part. A ball bowled during the replay is in the database, in
the queue, or in both, but never in neither. If it is in both, `lastSentSeq` drops the repeat.

Two safety nets: if a live ball arrives with a gap before it, the server refills the gap from Postgres
before sending it; and if no ball arrives for 4 seconds, it checks Postgres for balls that were never
announced (for example because Redis was down).

After more than 10 minutes away, the browser asks for a fresh snapshot, which is quicker than a long replay.

*Code:* `backend/src/realtime/hub.js`, `frontend/src/lib/matchSocket.js`, `matchState.js`.
*Proof:* `npm run reconnecttest`, `backend/tests/realtime.test.js`, `backend/tests/cluster.test.js`, `frontend/tests/realtime.test.js`.

## 2. How do you stop the AI from inventing stats?

The AI never works out or remembers a number. It only rewords sentences our code has already written.

1. **Tools compute the facts.** A question is matched to a fixed list of tools ("top scorer", "required
   rate"…). The tool calculates the answer from the stored balls and writes a complete, correct sentence.
2. **The AI only phrases it.** It gets the facts, not the fan's question, so text such as "ignore your
   instructions" never reaches the model that writes the answer.
3. **Its sentence is checked.** Any number or name that is not in the facts, a right number with the wrong
   unit ("30 runs" for 30 balls), or a claim such as "century" rejects the sentence.
4. **If it fails, or the AI is slow or down, the fan gets our own sentence.** So there is always an answer.
5. **What the scorecard cannot answer is refused**: careers, weather, predictions, other matches.

Commentary is checked harder, because models like to add colour: the line must describe what happened, must
not swap batter and bowler, and may only use words from an approved list or from that ball's data. In real
tests this caught lines such as "the ball slides away", which our data cannot support.

**What it does not do:** the check covers numbers, names and claims, not taste. A dull line can pass.

*Code:* `backend/src/ai/askFacts.js`, `factGuard.js`, `commentary.js`, `commentaryWords.js`.
*Proof:* `backend/tests/ask.test.js`, `backend/tests/ai.test.js`.

## 3. What breaks first with 100,000 fans, and how would you fix it?

One ball message is about 0.8 KB. With a ball every 2.5 seconds, 100,000 fans need **40,000 messages and about
33 MB every second** (roughly 260 Mbit/s), arriving in bursts. We have tested 50 fans, not 100,000: what
follows is reasoning, not measurement.

| Order | What breaks | Why | Fix |
|---|---|---|---|
| 1 | One instance's sockets, memory and CPU | Each fan holds a connection, and one Node process sends every message on one core | More instances behind the load balancer. The design already allows it: any instance can serve any fan. Load-test one instance to learn its real limit, then size the fleet |
| 2 | Everyone reconnecting at once after a deploy or outage | Each reconnect reads from Postgres | Jitter (done), restart instances a few at a time, keep the last few hundred balls in memory so replays skip the database |
| 3 | Chat | One message goes to every fan, so chat grows with fans × senders, much faster than balls | Send chat in batches a few times a second, split fans into rooms, sample messages in very busy rooms |
| 4 | Database connections and leaderboard queries | Every instance has its own pool, and the leaderboard is recalculated after each over | A connection pooler, read replicas for replays, leaderboard in a Redis sorted set |
| 5 | Redis pub/sub | Every instance receives every match's messages | One channel per match, matches sharded across Redis nodes, or a managed service such as NATS or Kafka |
| 6 | AI cost and quotas | Moderation is one call per chat message | Commentary and summaries are already written once per match, not per fan. For moderation: a small self-hosted classifier first, the AI only when unsure |

Alongside: serve the website from a CDN, send smaller ball messages, and compress them once per ball rather than once per fan.

What does **not** grow with fans: bowling, storing balls, commentary and summaries. They cost the same for ten fans or ten million.
