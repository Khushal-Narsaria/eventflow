# Security & threat model

EventFlow is an **educational** event-access platform. It is not a certified identity, election or high-security admission product. A QR ticket is a bearer credential, not proof of identity; high-risk use would need additional controls and independent review.

## Assets and actors

| Asset | Why it matters |
|---|---|
| Seats (capacity) | Overbooking or seat theft harms organizers and participants |
| Ticket tokens | Bearer credentials for admission |
| Accounts and sessions | Access to registrations, organizer and admin functions |
| Participant data (name, email) | Personal data; minimized and scoped |
| Audit trail | Accountability for privileged actions and manual exceptions |

Actors: anonymous visitor, participant, organizer, check-in staff and administrator. Organizations are tenants: organizer, staff and admin roles are memberships within one organization.

## Controls

| Area | Control | Where |
|---|---|---|
| Passwords | bcrypt (cost 12 by default), min length 10, no reversible storage | `services/auth.service.js` |
| Sessions | 15-min access JWT (HS256, issuer/audience pinned, `alg` fixed); rotating refresh token hashed in DB, HttpOnly cookie, reuse detection revokes the family; logout revokes | ADR 0003 |
| Authorization | Role + organization membership + resource ownership/assignment checked in services on every request; unauthorized resources return 404 to avoid ID probing | `services/authz.service.js` |
| Input validation | Zod schemas (strict objects), prefixed-ID decoding, 32 KB JSON limit (413), malformed JSON 400 | `validation/schemas.js`, `app.js` |
| SQL injection | Placeholders only; LIKE terms escaped | `repositories/*` |
| Browser | Exact CORS origins, Helmet CSP (`default-src 'none'` on the API, strict CSP on Vercel), CSRF double-submit for cookie-authenticated mutations, React escaping (event descriptions rendered as text) | `middleware/security.js`, `apps/web/vercel.json` |
| Abuse | Redis-backed rate limits: login (per IP and per email), signup, registration (per user), scanning (per staff); 429 with `Retry-After` | `middleware/security.js` |
| QR credentials | HMAC-derived opaque tokens, only hashes stored, never logged | ADR 0004 |
| Privacy | Minimal fields; synthetic demo identities; staff lookup returns name and status only; exports scoped to the organizer's organization and expire after 24 h; CSV formula-injection guard | `checkin.service.js`, `worker/jobs/reportExport.js` |
| Audit | Actor, action, resource and request id for privileged actions; metadata redacted (passwords, tokens, personal free text); UPDATE/DELETE blocked by triggers | `migrations/004`, `shared.redact` |
| Errors and logs | Uniform error envelope; no SQL errors or stack traces to clients; infrastructure errors are not disguised as auth errors; pino redaction of auth headers, cookies and tokens | `middleware/errors.js`, `config/logger.js` |
| Secrets | Environment only; `.env` git-ignored; `.env.example` holds placeholders | repository |

## Threat cases and tests

| Threat | Expected behaviour | Test |
|---|---|---|
| Cross-organization ID guessing (edit, publish, cancel, analytics, roster, reports) | 404 / 403, no data changed | `tests/integration/security.test.js` |
| Unauthorized check-in (participant, unassigned staff, other-org staff) | 404 | `security.test.js` |
| Forged ticket token / token for another event | 404 `TICKET_INVALID` | `security.test.js`, E2E |
| Expired, forged, `alg=none` or revoked access token | 401 | `auth.test.js`, `apps/api/test/token.test.js` |
| Refresh-token reuse | whole session family revoked | `auth.test.js` |
| Replay of a used ticket / simultaneous duplicate scans | one check-in; replays return 200 `ALREADY_CHECKED_IN` | `security.test.js`, `concurrency.test.js`, load test |
| Duplicate registration (double click, parallel requests) | one registration; replay returns 200 | `registration.test.js`, `concurrency.test.js` |
| Brute-force login | 429 after the limit | `auth.test.js` |
| SQL injection in search and ids | treated as data / 422 | `security.test.js` |
| Malformed JSON / oversized payload | 400 / 413 | `auth.test.js`, `security.test.js` |
| Unsafe HTML in event descriptions | stored as text, rendered escaped, CSP header present | `security.test.js`, E2E |
| Privilege escalation via admin endpoints | 403 for non-admins; admins cannot grant roles in other organizations | `security.test.js` |
| Audit tampering | UPDATE/DELETE rejected by the database | `security.test.js` |
| CSV formula injection in exports | cells prefixed with `'` | `worker.test.js`, `apps/worker/test/csv.test.js` |

## Data retention

* Refresh sessions expire after 7 days; revoked and expired rows can be purged.
* Report artifacts are deleted after `REPORT_TTL_HOURS` (default 24 h) by the worker.
* Idempotency keys are only needed for the retry window and can be purged after 24 h.
* Account deletion: disable the account (revokes sessions immediately). Personal fields can then be anonymized while keeping registrations for aggregate statistics; the audit log keeps actor ids only.

## Known limitations

* No MFA, no email verification flow (demo accounts use synthetic `.test` addresses).
* Rate limits are per process + Redis. A distributed attacker would need upstream protection (CDN/WAF).
* QR tokens are bearer credentials: a screenshot works until the ticket is used or revoked.
