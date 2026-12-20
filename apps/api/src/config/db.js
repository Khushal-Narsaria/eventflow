import fs from 'node:fs';
import mysql from 'mysql2/promise';
import { env } from './env.js';

/** Connection options shared by the pool, the migration runner and tests. */
export function connectionOptions(overrides = {}) {
  return {
    host: env.DATABASE_HOST,
    port: env.DATABASE_PORT,
    user: env.DATABASE_USER,
    password: env.DATABASE_PASSWORD,
    database: env.DATABASE_NAME,
    timezone: 'Z',
    ssl: env.DATABASE_SSL
      ? { rejectUnauthorized: true, ...(env.DATABASE_SSL_CA ? { ca: fs.readFileSync(env.DATABASE_SSL_CA, 'utf8') } : {}) }
      : undefined,
    allowPublicKeyRetrieval: env.DATABASE_ALLOW_PUBLIC_KEY_RETRIEVAL,
    ...overrides,
  };
}

export const pool = mysql.createPool({
  ...connectionOptions(),
  connectionLimit: env.DATABASE_POOL_SIZE,
  waitForConnections: true,
  queueLimit: 0, // all DATETIME values are UTC (timezone: 'Z')
  supportBigNumbers: true,
  decimalNumbers: true,
});

// Pool saturation metrics (blueprint 12, observability).
let inUse = 0;
pool.on('acquire', () => {
  inUse += 1;
});
pool.on('release', () => {
  inUse = Math.max(0, inUse - 1);
});
export const poolStats = () => ({ in_use: inUse, limit: env.DATABASE_POOL_SIZE });

const RETRYABLE = new Set(['ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Runs fn(conn) inside one transaction on one pooled connection. Deadlocks and lock
 * wait timeouts are retried a bounded number of times with jittered backoff.
 */
export async function withTransaction(fn, { retries = 3 } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      try {
        await conn.rollback();
      } catch {
        /* connection may already be closed */
      }
      if (RETRYABLE.has(err.code) && attempt < retries) {
        await sleep(20 * attempt + Math.floor(Math.random() * 30));
        continue;
      }
      throw err;
    } finally {
      conn.release();
    }
  }
}

export async function closePool() {
  await pool.end();
}
