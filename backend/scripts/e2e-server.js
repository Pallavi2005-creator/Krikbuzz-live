/**
 * A complete throwaway site for browser tests: temporary Postgres (or E2E_DATABASE_URL), test
 * accounts, no AI keys. Everything is deleted when it stops.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let url = process.env.E2E_DATABASE_URL;
let cleanUp = async () => {};
if (!url) {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const port = 55000 + Math.floor(Math.random() * 900);
  const dir = path.join(os.tmpdir(), `krikbuzz-e2e-pg-${process.pid}`);
  const db = new EmbeddedPostgres({ databaseDir: dir, user: 'postgres', password: 'postgres', port, persistent: false, initdbFlags: ['--encoding=UTF8', '--locale=C'], onLog: () => {} });
  await db.initialise();
  await db.start();
  await db.createDatabase('krikbuzz_e2e');
  url = `postgres://postgres:postgres@localhost:${port}/krikbuzz_e2e`;
  cleanUp = async () => {
    await db.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  };
}

Object.assign(process.env, {
  DATABASE_URL: url, DATABASE_SSL: 'false', PORT: process.env.E2E_PORT || '8090', LOG_LEVEL: 'warn', REDIS_URL: '', CORS_ORIGINS: process.env.E2E_CORS_ORIGINS || '',
  JWT_SECRET: 'e2e-only-secret-that-is-long-enough-000', ADMIN_EMAIL: 'admin@example.com', ADMIN_PASSWORD: 'admin-pass-123',
  LLM_PROVIDERS: 'groq', GROQ_API_KEY: '', SIM_MS_PER_BALL: process.env.SIM_MS_PER_BALL || '1000',
});
const exit = process.exit.bind(process);
process.exit = (code) => cleanUp().finally(() => exit(code)); // server.js ends with process.exit
await import('../src/server.js');
