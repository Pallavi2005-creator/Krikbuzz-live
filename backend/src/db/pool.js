/** Postgres connection pool. Works with local Postgres and hosted Supabase/Neon (set DATABASE_SSL=true). */
import pg from 'pg';
import { config } from '../config.js';

export function createPool(connectionString = config.databaseUrl) {
  return new pg.Pool({
    connectionString,
    max: config.dbPoolMax,
    min: Math.min(4, config.dbPoolMax), // stay open when idle: connecting to a hosted database takes several round trips
    keepAlive: true,
    ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
}
