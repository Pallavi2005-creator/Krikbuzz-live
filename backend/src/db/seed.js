/** npm run seed: applies migrations, creates the demo match and the admin from ADMIN_EMAIL / ADMIN_PASSWORD. */
import { config } from '../config.js';
import { logger } from '../logger.js';
import { createPool } from './pool.js';
import { runMigrations } from './migrate.js';
import { ensureDemoMatch } from '../services/matchService.js';
import { upsertAdmin } from '../services/authService.js';

const pool = createPool();
try {
  await runMigrations(pool, logger);
  await ensureDemoMatch(pool, { msPerBall: config.sim.msPerBall, oversPerInnings: config.sim.oversPerInnings });
  if (!config.adminEmail || config.adminPassword.length < 8) {
    logger.warn('ADMIN_EMAIL / ADMIN_PASSWORD (8+ characters) not set: no admin created');
  } else {
    const admin = await upsertAdmin(pool, { email: config.adminEmail, password: config.adminPassword, name: config.adminName });
    logger.info({ email: admin.email }, 'admin account ready');
  }
} catch (err) {
  logger.error({ err }, 'seed failed');
  process.exitCode = 1;
} finally {
  await pool.end();
}
