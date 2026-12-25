import { defineConfig, devices } from '@playwright/test';

// BASE_URL tests a running site; without it a throwaway one is started (npm run build first).
const port = 8091;
const channel = process.env.PW_CHANNEL ?? (process.platform === 'win32' && !process.env.CI ? 'msedge' : undefined); // the installed Edge: nothing to download
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  retries: process.env.CI ? 1 : 0,
  workers: 2,
  reporter: 'list',
  use: { baseURL: process.env.BASE_URL || `http://localhost:${port}`, channel, trace: 'retain-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], viewport: { width: 360, height: 740 } } },
    { name: 'desktop', use: { viewport: { width: 1280, height: 860 } } },
  ],
  webServer: process.env.BASE_URL ? undefined : {
    command: 'node ../backend/scripts/e2e-server.js', url: `http://localhost:${port}/api/health`, env: { E2E_PORT: String(port) }, timeout: 90_000, reuseExistingServer: false,
  },
});
