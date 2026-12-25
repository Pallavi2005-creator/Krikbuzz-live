/**
 * A tiny TCP server speaking the Redis protocol for the handful of commands we use, so the
 * two-instance test runs on machines without Redis. CI sets TEST_REDIS_URL and uses a real one.
 */
import net from 'node:net';

const bulk = (s) => (s === null ? '$-1\r\n' : `$${Buffer.byteLength(String(s))}\r\n${s}\r\n`);
const array = (items) => `*${items.length}\r\n${items.join('')}`;
const int = (n) => `:${n}\r\n`;

export async function startFakeRedis() {
  const strings = new Map();
  const zsets = new Map();
  const channels = new Map(); // channel -> Set<socket>
  const sockets = new Set();
  const zset = (k) => zsets.get(k) ?? zsets.set(k, new Map()).get(k);
  const sorted = (k) => [...zset(k)].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1));

  function run(socket, [name, ...a]) {
    switch (name.toUpperCase()) {
      case 'INFO': return bulk('redis_version:7.0.0\r\nloading:0');
      case 'SET': strings.set(a[0], a[1]); return '+OK\r\n';
      case 'GET': return bulk(strings.get(a[0]) ?? null);
      case 'ZREMRANGEBYSCORE': { let n = 0; for (const [m, s] of zset(a[0])) if (s <= Number(a[2])) { zset(a[0]).delete(m); n += 1; } return int(n); }
      case 'ZADD': zset(a[0]).set(a[2], Number(a[1])); return int(1);
      case 'ZREM': return int(Number(zset(a[0]).delete(a[1])));
      case 'ZRANK': return int(sorted(a[0]).findIndex(([m]) => m === a[1]));
      case 'ZRANGE': return array(sorted(a[0]).slice(Number(a[1]), Number(a[2]) + 1).flatMap(([m, s]) => [bulk(m), bulk(s)]));
      case 'PEXPIRE': return int(1);
      case 'PUBLISH': {
        const to = channels.get(a[0]) ?? new Set();
        for (const s of to) s.write(array([bulk('message'), bulk(a[0]), bulk(a[1])]));
        return int(to.size);
      }
      case 'SUBSCRIBE':
        channels.set(a[0], (channels.get(a[0]) ?? new Set()).add(socket));
        return array([bulk('subscribe'), bulk(a[0]), int(1)]);
      case 'PING': case 'CLIENT': return '+OK\r\n';
      default: return `-ERR unknown command '${name}'\r\n`;
    }
  }

  const server = net.createServer((socket) => {
    sockets.add(socket);
    let buffer = Buffer.alloc(0);
    let queued = null;
    socket.on('error', () => {});
    socket.on('close', () => { sockets.delete(socket); for (const set of channels.values()) set.delete(socket); });
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (let command = read(); command; command = read()) {
        const name = command[0].toUpperCase();
        if (name === 'MULTI') { queued = []; socket.write('+OK\r\n'); }
        else if (name === 'EXEC') { const out = queued.map((c) => run(socket, c)); queued = null; socket.write(array(out)); }
        else if (queued) { queued.push(command); socket.write('+QUEUED\r\n'); }
        else socket.write(run(socket, command));
      }
    });
    function read() {
      let at = 0;
      const line = () => { const end = buffer.indexOf('\r\n', at); if (end < 0) return null; const s = buffer.toString('utf8', at, end); at = end + 2; return s; };
      const head = line();
      if (!head) return null;
      const out = [];
      for (let i = 0; i < Number(head.slice(1)); i += 1) {
        const size = line();
        if (!size) return null;
        const n = Number(size.slice(1));
        if (buffer.length < at + n + 2) return null;
        out.push(buffer.toString('utf8', at, at + n));
        at += n + 2;
      }
      buffer = buffer.subarray(at);
      return out;
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `redis://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => { for (const s of sockets) s.destroy(); server.close(resolve); }),
  };
}
