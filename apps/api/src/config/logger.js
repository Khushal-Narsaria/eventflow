import pino from 'pino';
import { env } from './env.js';

// Structured JSON logs. Credentials and ticket tokens are redacted and must never be logged.
export const logger = pino({
  level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
  base: { service: 'api' },
  redact: {
    paths: [
      'req.headers.authorization',
      'req.headers.cookie',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      '*.password',
      '*.ticket_token',
      '*.token',
      '*.access_token',
    ],
    censor: '[REDACTED]',
  },
});
