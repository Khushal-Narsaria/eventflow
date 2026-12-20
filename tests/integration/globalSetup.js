// Applies migrations to the test database once before the integration suite.
export default async function setup() {
  process.env.DATABASE_NAME = process.env.TEST_DATABASE_NAME || 'eventflow_test';
  process.env.JWT_ACCESS_SECRET ||= 'integration-test-access-secret-0123456789';
  process.env.TICKET_SECRET ||= 'integration-test-ticket-secret-0123456789';
  const { migrate } = await import('../../database/migrate.js');
  await migrate({ database: process.env.DATABASE_NAME, log: () => {} });
  const { closePool } = await import('../../apps/api/src/config/db.js');
  await closePool();
}
