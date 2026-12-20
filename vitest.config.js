import { defineConfig } from 'vitest/config';

// Unit tests: pure logic, no database or Redis.
export default defineConfig({
  test: {
    include: ['packages/**/*.test.js', 'apps/**/*.test.js'],
    exclude: ['**/node_modules/**', 'apps/web/dist/**'],
    environment: 'node',
    env: {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'unit-test-access-secret-0123456789abcdef',
      TICKET_SECRET: 'unit-test-ticket-secret-0123456789abcdef',
    },
  },
});
