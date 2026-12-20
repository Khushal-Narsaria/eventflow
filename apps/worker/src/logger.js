import pino from 'pino';
import { env } from '@eventflow/api/config/env.js';

export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  base: { service: 'worker' },
  redact: { paths: ['*.token', '*.ticket_token', '*.password'], censor: '[REDACTED]' },
});
