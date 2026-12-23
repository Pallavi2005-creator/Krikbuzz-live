/**
 * npm run db:local: runs a real Postgres on this machine for development, with no install
 * (embedded-postgres downloads the binaries through npm). Keep it running in its own terminal.
 * Data lives in ~/.krikbuzz-live/pgdata (outside OneDrive), port 54329, database "krikbuzz".
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';

const dir = process.env.LOCAL_PG_DIR || path.join(os.homedir(), '.krikbuzz-live', 'pgdata');
const port = Number(process.env.LOCAL_PG_PORT || 54329);
const server = new EmbeddedPostgres({
  databaseDir: dir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  initdbFlags: ['--encoding=UTF8', '--locale=C'], // Windows would default to WIN1252: no emoji or Hindi
  onLog: () => {},
});

const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
if (fresh) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await server.initialise();
}
await server.start();

const admin = new pg.Client(`postgres://postgres:postgres@localhost:${port}/postgres`);
await admin.connect();
const { rows: [existing] } = await admin.query(
  "SELECT pg_encoding_to_char(encoding) AS encoding FROM pg_database WHERE datname = 'krikbuzz'",
);
if (existing && existing.encoding !== 'UTF8') {
  // Created before the encoding was fixed. Keep the old data under another name.
  const backup = `krikbuzz_${existing.encoding.toLowerCase()}_${Date.now()}`;
  await admin.query(`ALTER DATABASE krikbuzz RENAME TO ${backup}`);
  console.log(`Old ${existing.encoding} database kept as "${backup}"; creating a UTF-8 one.`);
}
if (!existing || existing.encoding !== 'UTF8') {
  await admin.query("CREATE DATABASE krikbuzz ENCODING 'UTF8' LC_COLLATE 'C' LC_CTYPE 'C' TEMPLATE template0");
}
await admin.end();
console.log(`Postgres running: postgres://postgres:postgres@localhost:${port}/krikbuzz (Ctrl+C to stop)`);
const stop = async () => {
  await server.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
