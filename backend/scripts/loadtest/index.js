/**
 * Load test: N WebSocket fans on one match.
 *   npm run loadtest -- --url http://localhost:8080 --clients 50 --seconds 40
 * Pass: every client receives every ball, in order, once, each within 1 s of being stored.
 * Latency = local receipt time - server storedAt, corrected for the clock difference between
 * the two machines (estimated with pings), so it is also valid against a deployed server.
 */
import { checkSequence, clockOffset, getJson, openClient, parseArgs, percentile, sleep } from './lib.js';

const args = parseArgs({ url: 'http://localhost:8080', match: 'demo', clients: 50, seconds: 40 });
const api = `${args.url}/api/matches/${args.match}`;
const LIMIT_MS = 1000;

const { match } = await getJson(api);
const since = match.lastSeq;
console.log(`Opening ${args.clients} clients on ${args.url}, match "${args.match}", since=${since}, for ${args.seconds} s ...`);
const clients = await Promise.all(Array.from({ length: args.clients }, () => openClient({ ...args, since }).ready));
const { offset, rtt } = await clockOffset(clients[0]);
await sleep(args.seconds * 1000);

// The last ball counted is one that has had more than the limit to reach everyone.
const cutoff = Date.now();
await sleep(LIMIT_MS + 500);
const { balls: truth } = await getJson(`${api}/balls?since=${since}`);
const last = truth.filter((b) => Date.parse(b.createdAt) - offset <= cutoff).at(-1)?.seq ?? since;
const expected = last - since;
const dropped = clients.filter((c) => c.closed).length;

const results = clients.map((c) => checkSequence(c.balls, since + 1, last));
const latencies = [];
let unmeasured = 0;
for (const c of clients) {
  for (const b of c.balls) {
    if (b.seq > last) continue;
    if (b.storedAt) latencies.push(b.receivedAt - (Date.parse(b.storedAt) - offset));
    else if (Date.parse(b.createdAt) - offset > c.openedAt) latencies.push(b.receivedAt - (Date.parse(b.createdAt) - offset));
    else unmeasured += 1; // bowled before this client connected: replayed, so it has no live latency
  }
}
latencies.sort((a, b) => a - b);
for (const c of clients) c.ws.terminate();

const sum = (key) => results.reduce((total, r) => total + (Array.isArray(r[key]) ? r[key].length : r[key]), 0);
const counts = results.map((r) => r.received);
const ms = (x) => (x === null ? 'n/a' : `${x.toFixed(1)} ms`);
const max = latencies.at(-1) ?? null;
const checks = {
  'balls were bowled during the test': expected > 0 && latencies.length > 0,
  'no client was disconnected': dropped === 0,
  'every client got every ball': sum('missing') === 0,
  'no duplicates': sum('duplicates') === 0,
  'no out-of-order balls': sum('outOfOrder') === 0,
  'every ball within 1 s': max !== null && max < LIMIT_MS,
};

console.log(`
=== Load test report ===
Clients                 ${args.clients} (${dropped} disconnected)
Balls bowled            ${expected} (seq ${since + 1} to ${last})
Balls per client        min ${Math.min(...counts)}, max ${Math.max(...counts)}, expected ${expected}
Deliveries checked      ${counts.reduce((a, b) => a + b, 0)} of ${expected * args.clients}
Missing / dup / order   ${sum('missing')} / ${sum('duplicates')} / ${sum('outOfOrder')}
Latency p50             ${ms(percentile(latencies, 50))}
Latency p95             ${ms(percentile(latencies, 95))}
Latency max             ${ms(max)}
Latency samples         ${latencies.length} (${unmeasured} replayed on connect, not timed)
Clock offset / RTT      ${ms(offset)} / ${ms(rtt)}
`);
for (const [name, ok] of Object.entries(checks)) console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
const passed = Object.values(checks).every(Boolean);
console.log(`\nRESULT: ${passed ? 'PASS' : 'FAIL'}`);
process.exit(passed ? 0 : 1);
