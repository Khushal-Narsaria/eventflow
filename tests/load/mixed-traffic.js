// Mixed reads and writes at a constant arrival rate: catalog, event detail, my registrations,
// organizer analytics (reads) and registrations (writes) across 50 events.
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';

const data = JSON.parse(open(__ENV.TOKENS_FILE || './.tokens.json'));
const BASE = __ENV.BASE_URL || 'http://localhost:4200';
const RATE = Number(__ENV.RATE || 100);
const DURATION = __ENV.DURATION || '60s';

export const options = {
  scenarios: {
    mixed: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 100, maxVUs: 400 },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    'http_req_duration{name:catalog}': ['p(95)<5000'],
    'http_req_duration{name:event_detail}': ['p(95)<5000'],
    'http_req_duration{name:my_registrations}': ['p(95)<5000'],
    'http_req_duration{name:analytics}': ['p(95)<5000'],
    'http_req_duration{name:register}': ['p(95)<5000'],
  },
};

export default function () {
  const i = exec.scenario.iterationInTest;
  const user = data.participants[i % data.participants.length];
  const event = data.mixed_events[Math.floor(i / data.participants.length) % data.mixed_events.length];
  const auth = { Authorization: `Bearer ${user}` };
  const r = i % 10;
  let res;
  if (r < 4) res = http.get(`${BASE}/events?limit=12`, { tags: { name: 'catalog' } });
  else if (r < 6) res = http.get(`${BASE}/events/${event}`, { headers: auth, tags: { name: 'event_detail' } });
  else if (r < 7) res = http.get(`${BASE}/me/registrations`, { headers: auth, tags: { name: 'my_registrations' } });
  else if (r < 8) res = http.get(`${BASE}/events/${data.mixed_events[i % data.mixed_events.length]}/analytics`, {
    headers: { Authorization: `Bearer ${data.organizer}` }, tags: { name: 'analytics' } });
  else res = http.post(`${BASE}/events/${event}/register`, JSON.stringify({ accept_terms: true }), {
    headers: { ...auth, 'Content-Type': 'application/json', 'Idempotency-Key': `mixed-key-${i}` }, tags: { name: 'register' } });
  check(res, { 'status 2xx': (x) => x.status >= 200 && x.status < 300 });
}
