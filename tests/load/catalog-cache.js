// Public catalog p95 with the Redis cache (identical query -> X-Cache HIT) versus without it
// (a distinct `from` per request -> new cache key -> X-Cache MISS, served by MySQL).
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const BASE = __ENV.BASE_URL || 'http://localhost:4200';
const RATE = Number(__ENV.RATE || 100);
const cacheStatus = { HIT: new Counter('cache_hit'), MISS: new Counter('cache_miss') };
const FROM = new Date(Date.now() + 60_000).toISOString();

export const options = {
  scenarios: {
    with_cache: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: '30s', preAllocatedVUs: 50, maxVUs: 200, exec: 'cached' },
    without_cache: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: '30s', preAllocatedVUs: 50, maxVUs: 200, exec: 'uncached', startTime: '35s' },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    'http_req_duration{scenario:with_cache}': ['p(95)<5000'],
    'http_req_duration{scenario:without_cache}': ['p(95)<5000'],
    http_req_failed: ['rate==0'],
  },
};

function get(url) {
  const res = http.get(url, { tags: { name: 'catalog' } });
  check(res, { 'status 200': (r) => r.status === 200 });
  const c = res.headers['X-Cache'];
  if (cacheStatus[c]) cacheStatus[c].add(1);
}

export function cached() {
  get(`${BASE}/events?limit=12&from=${encodeURIComponent(FROM)}`);
}

export function uncached() {
  const from = new Date(Date.parse(FROM) + exec.scenario.iterationInTest * 1000).toISOString();
  get(`${BASE}/events?limit=12&from=${encodeURIComponent(from)}`);
}
