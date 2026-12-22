import { inject } from 'vitest';

process.env.DATABASE_URL = inject('databaseUrl');
process.env.JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-signing-0123456789';
process.env.LOG_LEVEL = 'silent';
process.env.BCRYPT_ROUNDS = '4';
process.env.AUTH_RATE_LIMIT = '10000';
