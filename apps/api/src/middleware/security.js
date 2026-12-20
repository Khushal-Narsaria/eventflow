import { timingSafeEqual } from 'node:crypto';
import cors from 'cors';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { env } from '../config/env.js';
import { getRedis } from '../config/redis.js';
import { AppError } from './errors.js';

export const CSRF_COOKIE = 'ef_csrf';
export const REFRESH_COOKIE = 'ef_refresh';

// Exact CORS origins only; credentials allowed for the refresh cookie.
export const corsMiddleware = cors({
  origin(origin, cb) {
    if (!origin || env.WEB_ORIGINS.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-CSRF-Token', 'X-Request-Id'],
  exposedHeaders: ['X-Request-Id', 'Retry-After'],
  maxAge: 600,
});

// The API serves JSON only, so a locked-down CSP is safe here.
export const helmetMiddleware = helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"] },
  },
  crossOriginResourcePolicy: { policy: 'same-site' },
});

/**
 * Double-submit CSRF protection for cookie-authenticated mutations (/auth/refresh, /auth/logout).
 * The token is returned in the login response body and set as a cookie; both must match.
 */
export function requireCsrf(req, _res, next) {
  const header = req.get('x-csrf-token') || '';
  const cookie = req.cookies?.[CSRF_COOKIE] || '';
  const ok =
    header.length > 0 &&
    header.length === cookie.length &&
    timingSafeEqual(Buffer.from(header), Buffer.from(cookie));
  if (!ok) return next(new AppError(403, 'CSRF_FAILED', 'Missing or invalid CSRF token'));
  next();
}

function limiter({ name, windowMs, limit, key }) {
  if (!env.RATE_LIMIT_ENABLED) return (_req, _res, next) => next();
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: key,
    store: new RedisStore({ prefix: `rl:${name}:`, sendCommand: (...args) => getRedis().call(...args) }),
    handler: (req, res, _next, options) => {
      const retryAfter = Math.ceil(options.windowMs / 1000);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        error: {
          code: 'RATE_LIMITED',
          message: 'Too many requests. Please retry later.',
          details: { retry_after_seconds: retryAfter },
          request_id: req.id,
        },
      });
    },
  });
}

const ipKey = (req) => req.ip;
const userKey = (req) => (req.auth ? `u:${req.auth.userId}` : `ip:${req.ip}`);

export const loginLimiter = limiter({
  name: 'login',
  windowMs: 60_000,
  limit: 10,
  key: (req) => `${req.ip}:${String(req.body?.email || '').toLowerCase()}`,
});
export const signupLimiter = limiter({ name: 'signup', windowMs: 60_000, limit: 10, key: ipKey });
export const registrationLimiter = limiter({ name: 'register', windowMs: 60_000, limit: 30, key: userKey });
export const scanLimiter = limiter({ name: 'scan', windowMs: 60_000, limit: 240, key: userKey });
