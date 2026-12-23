/**
 * Starts a throwaway real Postgres for the test run (or uses TEST_DATABASE_URL if set),
 * applies the migrations once and hands the URL to the test workers.
 */
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { runMigrations } from '../src/db/migrate.js';

export default async function setup({ provide }) {
  let url = process.env.TEST_DATABASE_URL;
  let embedded = null;
  let dir = null;
  if (!url) {
    const port = 54400 + Math.floor(Math.random() * 500);
    dir = path.join(os.tmpdir(), `krikbuzz-test-pg-${process.pid}-${Date.now()}`);
    embedded = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
    await embedded.initialise();
    await embedded.start();
    await embedded.createDatabase('krikbuzz_test');
    url = `postgres://postgres:postgres@localhost:${port}/krikbuzz_test`;
  }
  const pool = new pg.Pool({ connectionString: url });
  await runMigrations(pool, { info() {} });
  await pool.end();
  provide('databaseUrl', url);

  return async () => {
    if (embedded) await embedded.stop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  };
}
