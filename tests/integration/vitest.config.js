import { defineConfig } from 'vitest/config';

// API, database and worker integration tests against real MySQL (eventflow_test) and Redis (db 1).
export default defineConfig({
  test: {
    include: ['tests/integration/**/*.test.js'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 60_000,
    globalSetup: ['tests/integration/globalSetup.js'],
    env: {
      NODE_ENV: 'test',
      DATABASE_NAME: process.env.TEST_DATABASE_NAME || 'eventflow_test',
      REDIS_URL: process.env.TEST_REDIS_URL || 'redis://127.0.0.1:6379/1',
      DATABASE_POOL_SIZE: '30',
      BCRYPT_COST: '4',
      RATE_LIMIT_ENABLED: 'true',
      JWT_ACCESS_SECRET: process.env.JWT_ACCESS_SECRET || 'integration-test-access-secret-0123456789',
      TICKET_SECRET: process.env.TICKET_SECRET || 'integration-test-ticket-secret-0123456789',
      REPORT_STORAGE_DIR: './storage/test-reports',
    },
  },
});
