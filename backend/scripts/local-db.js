/**
 * npm run db:local: runs a real Postgres on this machine for development, with no install
 * (embedded-postgres downloads the binaries through npm). Keep it running in its own terminal.
 * Data lives in ~/.krikbuzz-live/pgdata (outside OneDrive), port 54329, database "krikbuzz".
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = process.env.LOCAL_PG_DIR || path.join(os.homedir(), '.krikbuzz-live', 'pgdata');
const port = Number(process.env.LOCAL_PG_PORT || 54329);
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: 'postgres',
  password: 'postgres',
  port,
  persistent: true,
  onLog: () => {},
});

const fresh = !fs.existsSync(path.join(dir, 'PG_VERSION'));
if (fresh) {
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  await pg.initialise();
}
await pg.start();
try {
  await pg.createDatabase('krikbuzz');
} catch {
  /* already exists */
}
console.log(`Postgres running: postgres://postgres:postgres@localhost:${port}/krikbuzz (Ctrl+C to stop)`);
const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
