import client from 'prom-client';

export const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'eventflow_api_' });

const httpDuration = new client.Histogram({
  name: 'eventflow_http_request_duration_seconds',
  help: 'HTTP request latency (use histogram_quantile for p50/p95)',
  labelNames: ['method', 'route', 'status'],
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

const httpErrors = new client.Counter({
  name: 'eventflow_http_errors_total',
  help: 'HTTP responses with status >= 500',
  labelNames: ['route'],
  registers: [registry],
});

export const dbPoolInUse = new client.Gauge({
  name: 'eventflow_db_pool_in_use',
  help: 'MySQL pool connections currently checked out (saturation)',
  registers: [registry],
});

export const queueDepth = new client.Gauge({
  name: 'eventflow_queue_depth',
  help: 'BullMQ jobs by state',
  labelNames: ['state'],
  registers: [registry],
});

export const outboxPending = new client.Gauge({
  name: 'eventflow_outbox_pending',
  help: 'Outbox events not yet published to the queue',
  registers: [registry],
});

export function observeRequest(method, route, status, seconds) {
  httpDuration.labels(method, route, String(status)).observe(seconds);
  if (status >= 500) httpErrors.labels(route).inc();
}
