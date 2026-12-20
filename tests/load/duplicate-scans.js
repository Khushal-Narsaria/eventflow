// Simultaneous duplicate scans: 50 staff devices scan the same ticket, and 100 other tickets are
// each scanned by two devices at once. Exactly one check-in per ticket must be recorded.
import http from 'k6/http';
import exec from 'k6/execution';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

const data = JSON.parse(open(__ENV.TOKENS_FILE || './.tokens.json'));
const BASE = __ENV.BASE_URL || 'http://localhost:4200';
const admitted = new Counter('admitted');
const duplicates = new Counter('duplicates_detected');
const transportErrors = new Counter('transport_errors'); // never reached the API (status 0)

export const options = {
  scenarios: {
    same_ticket: { executor: 'per-vu-iterations', vus: 50, iterations: 1, exec: 'sameTicket', maxDuration: '1m' },
    ticket_pairs: { executor: 'per-vu-iterations', vus: 200, iterations: 1, exec: 'ticketPairs', maxDuration: '1m', startTime: '5s' },
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(95)', 'p(99)', 'max'],
  thresholds: { http_req_failed: ['rate==0'], 'http_req_duration{name:scan}': ['p(95)<30000'] },
};

function scan(token, staffIndex) {
  const res = http.post(`${BASE}/events/${data.scan_event}/checkins`, JSON.stringify({ ticket_token: token }), {
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.staff[staffIndex % data.staff.length]}` },
    tags: { name: 'scan' },
  });
  check(res, { 'scan accepted (201/200)': (r) => r.status === 201 || r.status === 200 });
  if (res.status === 0) transportErrors.add(1);
  else if (res.status !== 200 && res.status !== 201) console.error(`scan failed: HTTP ${res.status} ${res.body}`);
  if (res.status === 201) admitted.add(1);
  if (res.status !== 0 && res.json('status') === 'ALREADY_CHECKED_IN') duplicates.add(1);
}

export function sameTicket() {
  scan(data.tickets[0], exec.scenario.iterationInTest);
}

export function ticketPairs() {
  const i = exec.scenario.iterationInTest; // 0..199 -> tickets 1..100, two scans each
  scan(data.tickets[1 + Math.floor(i / 2)], i);
}
