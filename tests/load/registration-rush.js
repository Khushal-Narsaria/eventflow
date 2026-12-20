// 200 users race for 100 seats at the same instant (blueprint 11/18).
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const data = JSON.parse(open(__ENV.TOKENS_FILE || './.tokens.json'));
const BASE = __ENV.BASE_URL || 'http://localhost:4200';
const transportErrors = new Counter('transport_errors'); // never reached the API (status 0)
const outcomes = { CONFIRMED: new Counter('outcome_confirmed'), WAITLISTED: new Counter('outcome_waitlisted') };

export const options = {
  scenarios: { rush: { executor: 'per-vu-iterations', vus: 200, iterations: 1, maxDuration: '2m' } },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: { http_req_failed: ['rate==0'], 'http_req_duration{name:register}': ['p(95)<30000'] },
};

export default function () {
  const i = exec.scenario.iterationInTest; // 0..199, one participant each
  const res = http.post(`${BASE}/events/${data.rush_event}/register`, JSON.stringify({ accept_terms: true }), {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.participants[i]}`, 'Idempotency-Key': `rush-key-${i}` },
    tags: { name: 'register' },
  });
  check(res, { 'registered (201)': (r) => r.status === 201 });
  if (res.status === 0) transportErrors.add(1);
  const status = res.status === 0 ? null : res.json('status');
  if (outcomes[status]) outcomes[status].add(1);
}
