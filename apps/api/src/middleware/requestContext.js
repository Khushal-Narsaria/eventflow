import { randomUUID } from 'node:crypto';
import pinoHttp from 'pino-http';
import { logger } from '../config/logger.js';
import { observeRequest } from '../services/metrics.service.js';

const VALID_ID = /^[A-Za-z0-9-]{8,64}$/;

/** Correlation ID: reuse a well-formed inbound X-Request-Id, otherwise generate one. */
export function requestId(req, res, next) {
  const inbound = req.get('x-request-id');
  req.id = inbound && VALID_ID.test(inbound) ? inbound : randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
}

export const httpLogger = pinoHttp({
  logger,
  genReqId: (req) => req.id,
  customProps: (req) => ({ user_id: req.auth?.userId }),
  serializers: {
    req: (req) => ({ method: req.method, url: req.url }),
    res: (res) => ({ statusCode: res.statusCode }),
  },
});

/** Records latency per route for p50/p95 reporting at /metrics. */
export function timing(req, res, next) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    const route = req.route ? `${req.baseUrl}${req.route.path}` : 'unmatched';
    observeRequest(req.method, route, res.statusCode, seconds);
  });
  next();
}
