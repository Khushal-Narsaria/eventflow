import { defineConfig, devices } from '@playwright/test';

// End-to-end: a real API + web app against the migrated, seeded test database (eventflow_test)
// and Redis db 2, on their own ports so a running dev stack is untouched.
const API_PORT = 4100;
const WEB_PORT = 5174;
export const API_URL = `http://localhost:${API_PORT}`;
export const WEB_URL = `http://localhost:${WEB_PORT}`;
export const E2E_ENV = {
  NODE_ENV: 'test',
  API_PORT: String(API_PORT),
  WEB_ORIGIN: WEB_URL,
  DATABASE_NAME: 'eventflow_test',
  REDIS_URL: 'redis://127.0.0.1:6379/2',
  LOG_LEVEL: 'warn',
  REPORT_STORAGE_DIR: './storage/e2e-reports',
};

export default defineConfig({
  testDir: '.',
  testMatch: /.*\.spec\.js/,
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never', outputFolder: '../../playwright-report' }]] : 'list',
  outputDir: '../../test-results',
  globalSetup: './global-setup.js',
  use: {
    baseURL: WEB_URL,
    timezoneId: 'UTC',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'node apps/api/src/server.js',
      cwd: '../..',
      url: `${API_URL}/health`,
      env: E2E_ENV,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `npm run dev -w @eventflow/web -- --port ${WEB_PORT}`,
      cwd: '../..',
      url: WEB_URL,
      env: { VITE_API_URL: API_URL },
      reuseExistingServer: false,
      timeout: 90_000,
    },
  ],
});
