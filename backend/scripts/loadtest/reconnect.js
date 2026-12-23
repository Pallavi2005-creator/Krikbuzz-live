/**
 * Reconnect test: watch, drop for ~10 s, reconnect with the last seq seen.
 *   npm run reconnecttest -- --url http://localhost:8080 --offline 10
 * Pass: the missed balls arrive first and in order, then live ones, with no gap or duplicate.
 */
import { checkSequence, getJson, openClient, parseArgs, sleep } from './lib.js';

const args = parseArgs({ url: 'http://localhost:8080', match: 'demo', offline: 10, before: 8, after: 10 });
const { match } = await getJson(`${args.url}/api/matches/${args.match}`);
const start = match.lastSeq;

const first = await openClient({ ...args, since: start }).ready;
await sleep(args.before * 1000);
first.ws.terminate(); // like losing the network: no close handshake
await sleep(100);
const lastSeen = first.balls.at(-1)?.seq ?? start;
console.log(`Watched ${first.balls.length} balls (last seq ${lastSeen}); offline for ${args.offline} s ...`);
await sleep(args.offline * 1000);

const second = await openClient({ ...args, since: lastSeen }).ready;
await sleep(args.after * 1000);
second.ws.terminate();
const replayed = second.balls.filter((b) => !b.storedAt).length;
const last = second.balls.at(-1)?.seq ?? lastSeen;
const r = checkSequence([...first.balls, ...second.balls], start + 1, last);
const firstAfter = second.balls[0]?.seq;
const { balls: truth } = await getJson(`${args.url}/api/matches/${args.match}/balls?since=${start}`);
const storedMatches = truth.filter((b) => b.seq <= last).length === r.received;

console.log(`
=== Reconnect test report ===
Balls while offline     ${replayed} replayed first (seq ${firstAfter} to ${lastSeen + replayed})
Live after reconnect    ${second.balls.length - replayed}
Total sequence          seq ${start + 1} to ${last}, ${r.received} received
Missing / dup / order   ${r.missing.length} / ${r.duplicates} / ${r.outOfOrder}
`);
const checks = {
  'balls were missed while offline': replayed > 0,
  'replay starts right after the last seen ball': firstAfter === lastSeen + 1,
  'live balls follow the replay': second.balls.length > replayed,
  'no gaps, duplicates or reordering': !r.missing.length && !r.duplicates && !r.outOfOrder,
  'same balls as the REST API': storedMatches,
};
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
const passed = Object.values(checks).every(Boolean);
console.log(`\nRESULT: ${passed ? 'PASS' : 'FAIL'}`);
process.exit(passed ? 0 : 1);
