/** Shared pieces of the load and reconnect tests: arguments, a recording client, percentiles. */
import WebSocket from 'ws';

export function parseArgs(defaults) {
  const args = { ...defaults };
  for (let i = 2; i < process.argv.length; i += 1) {
    const [, key, inline] = process.argv[i].match(/^--([a-z]+)(?:=(.*))?$/) || [];
    if (!key || !(key in defaults)) throw new Error(`Unknown option ${process.argv[i]}. Options: ${Object.keys(defaults).map((k) => `--${k}`).join(' ')}`);
    const value = inline ?? process.argv[(i += 1)];
    args[key] = typeof defaults[key] === 'number' ? Number(value) : value;
  }
  args.url = args.url.replace(/\/$/, '');
  return args;
}

export async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function percentile(sorted, p) {
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)] : null;
}

/** Opens a socket and records every ball as { seq, receivedAt, storedAt, createdAt }. */
export function openClient({ url, match, since }) {
  const wsUrl = `${url.replace(/^http/, 'ws')}/ws?matchId=${encodeURIComponent(match)}&since=${since}`;
  const ws = new WebSocket(wsUrl);
  const client = { ws, balls: [], openedAt: null, closed: false, offsets: [] };
  client.ready = new Promise((resolve, reject) => {
    ws.once('open', () => {
      client.openedAt = Date.now();
      resolve(client);
    });
    ws.once('error', reject);
  });
  ws.on('error', () => {});
  ws.on('close', () => {
    client.closed = true;
  });
  ws.on('message', (data) => {
    const receivedAt = Date.now();
    const m = JSON.parse(data.toString());
    if (m.type === 'ball') client.balls.push({ seq: m.seq, receivedAt, storedAt: m.storedAt, createdAt: m.createdAt });
    if (m.type === 'pong') {
      const rtt = receivedAt - m.t;
      client.offsets.push({ rtt, offset: Date.parse(m.serverTime) - (m.t + rtt / 2) });
    }
  });
  return client;
}

/** Server clock minus local clock, from the ping with the shortest round trip. */
export async function clockOffset(client, pings = 5) {
  for (let i = 0; i < pings; i += 1) {
    client.ws.send(JSON.stringify({ type: 'ping', t: Date.now() }));
    await sleep(100);
  }
  await sleep(300);
  if (!client.offsets.length) throw new Error('the server did not answer pings');
  return client.offsets.reduce((best, o) => (o.rtt < best.rtt ? o : best));
}

/** Compares what a client received with the full expected range. */
export function checkSequence(balls, from, to) {
  const seqs = balls.map((b) => b.seq).filter((s) => s <= to);
  const seen = new Set(seqs);
  const missing = [];
  for (let s = from; s <= to; s += 1) if (!seen.has(s)) missing.push(s);
  return {
    received: seqs.length,
    missing,
    duplicates: seqs.length - seen.size,
    outOfOrder: seqs.filter((s, i) => i > 0 && s < seqs[i - 1]).length,
  };
}
