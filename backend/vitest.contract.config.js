import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { include: ['contract/**/*.contract.js'], testTimeout: 40_000 } });
