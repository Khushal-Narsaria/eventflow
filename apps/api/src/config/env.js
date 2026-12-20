import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { z } from 'zod';

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
config({ path: path.join(ROOT_DIR, '.env'), quiet: true });

const bool = (def) =>
  z
    .enum(['true', 'false'])
    .default(def)
    .transform((v) => v === 'true');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  LOG_LEVEL: z.string().default('info'),

  DATABASE_HOST: z.string().default('127.0.0.1'),
  DATABASE_PORT: z.coerce.number().int().default(3306),
  DATABASE_USER: z.string().default('eventflow'),
  DATABASE_PASSWORD: z.string().default(''),
  DATABASE_NAME: z.string().default('eventflow'),
  DATABASE_POOL_SIZE: z.coerce.number().int().positive().default(20),
  // Production: DATABASE_SSL=true (TLS with certificate verification, optional CA file).
  DATABASE_SSL: bool('false'),
  DATABASE_SSL_CA: z.string().optional().default(''),
  // Local Docker only: lets mysql2 fetch the server RSA key for caching_sha2_password without TLS.
  DATABASE_ALLOW_PUBLIC_KEY_RETRIEVAL: bool('false'),

  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),

  JWT_ACCESS_SECRET: z.string().min(32, 'JWT_ACCESS_SECRET must be at least 32 characters'),
  TICKET_SECRET: z.string().min(32, 'TICKET_SECRET must be at least 32 characters'),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().int().positive().default(7),
  BCRYPT_COST: z.coerce.number().int().min(4).max(15).default(12),
  COOKIE_SECURE: bool('false'),
  COOKIE_SAMESITE: z.enum(['strict', 'lax', 'none']).default('lax'),
  RATE_LIMIT_ENABLED: bool('true'),

  OFFER_TTL_MINUTES: z.coerce.number().int().positive().default(120),
  REPORT_STORAGE_DIR: z.string().default('./storage/reports'),
  REPORT_TTL_HOURS: z.coerce.number().int().positive().default(24),
  SMTP_URL: z.string().optional().default(''),
  MAIL_FROM: z.string().default('EventFlow <no-reply@eventflow.test>'),
  CATALOG_CACHE_TTL_SECONDS: z.coerce.number().int().positive().default(30),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // Print variable names only, never values.
  console.error('Invalid environment configuration:', parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  process.exit(1);
}

export const env = {
  ...parsed.data,
  WEB_ORIGINS: parsed.data.WEB_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean),
  REPORT_STORAGE_PATH: path.resolve(ROOT_DIR, parsed.data.REPORT_STORAGE_DIR),
};
