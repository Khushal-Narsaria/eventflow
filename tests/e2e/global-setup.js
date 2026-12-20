import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { E2E_ENV } from './playwright.config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Migrates and reseeds the isolated e2e database (and clears its Redis db) before the run. */
export default async function globalSetup() {
  const env = { ...process.env, ...E2E_ENV, BCRYPT_COST: '4' };
  const run = (args) => execFileSync(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' });
  run(['database/migrate.js', '--database', E2E_ENV.DATABASE_NAME]);
  run(['database/seeds/seed.js', '--reset']);
  const { default: Redis } = await import('ioredis');
  const redis = new Redis(E2E_ENV.REDIS_URL);
  await redis.flushdb();
  await redis.quit();
}
