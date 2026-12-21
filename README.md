# EventFlow · Event registration and check-in

[Local setup](#local-setup) · [What it guarantees](#what-it-guarantees) · [Portfolio](https://khushal-narsaria.github.io/)

What happens when two people claim the last seat? Follow the registration and cancellation flow to see how capacity, waitlist order and ticket validity stay consistent.

**Event registration & access management system.** Organizations publish capacity-limited events, participants register or join a FIFO waitlist, receive QR tickets, and check-in staff admit each ticket exactly once. Organizers get live occupancy, SQL-backed dashboards and an optional, clearly labeled attendance forecast.

React · Vite · Tailwind · Node.js · Express · MySQL 8 · Redis · BullMQ · Socket.IO · Python (Pandas, scikit-learn) · Vitest · Playwright · k6 · Docker · GitHub Actions

> Demo project with fictional organizations, people and events. QR tickets are bearer credentials, not proof of identity. This is an educational system, not a certified high-security admission product.

![Organizer analytics](docs/screenshots/05-organizer-analytics.png)

## What it guarantees

| Requirement | How | Evidence |
|---|---|---|
| Never overbook | Capacity counter row locked `FOR UPDATE` in the registration transaction + `CHECK` constraint | 200 concurrent users for 100 seats → exactly 100 confirmed (integration test and k6) |
| One registration per person | `UNIQUE (event_id, user_id)` + `Idempotency-Key` replay (201 new / 200 replay) | `tests/integration/registration.test.js`, `concurrency.test.js` |
| A ticket admits once | Unique check-in per registration, row lock, hashed opaque QR token | 250 simultaneous scans of 101 tickets → 101 check-ins |
| Waitlist is fair | FIFO by `queued_at, id`; offers hold a seat, expire once, promote the next person | worker + integration tests |
| Least privilege | Role + organization membership + ownership/assignment checked on every request; foreign resources return 404 | `tests/integration/security.test.js` |
| Nothing is silently lost | Transactional outbox → BullMQ with deduplicated, idempotent handlers | `tests/integration/worker.test.js` |

## Architecture

```
React SPA (Vercel) ──HTTPS/JSON──▶ Express API ──▶ MySQL 8 (source of truth)
        ▲                            │   │
        └──── Socket.IO rooms ◀──────┘   └──▶ Redis (cache, rate limits, queues)
                                              ▲
                     BullMQ worker ◀──────────┘  (outbox, emails, offers, exports)
Python analytics (offline) ──▶ read-only snapshot / attendance_forecasts table
```

* [Architecture, ER diagram, flows, operations](docs/architecture/README.md)
* [REST API (OpenAPI 3.1)](docs/api/openapi.yaml)
* [Architecture decision records](docs/decisions/README.md)
* [Security & threat model](docs/security/threat-model.md)
* [Performance report (measured)](docs/architecture/performance-report.md)
* [Analytics SQL with EXPLAIN](database/analytics_queries.sql)
* [EDA notebook](analytics/notebooks/01_eda.ipynb) · [Model evaluation](analytics/reports/evaluation.md)

### Key architecture decisions

1. **MySQL decides admissions** ([ADR 0001](docs/decisions/0001-mysql-row-lock-capacity-counter.md)). Redis is used for cache, rate limits and queues only and is never the source of truth for seats.
2. **Transactional outbox** ([ADR 0002](docs/decisions/0002-transactional-outbox.md)). Side effects are written in the same transaction and delivered at least once with idempotent handlers.
3. **Short-lived access token + rotating HttpOnly refresh cookie** ([ADR 0003](docs/decisions/0003-token-sessions.md)), with reuse detection and immediate revocation.
4. **Opaque QR tokens stored only as hashes** ([ADR 0004](docs/decisions/0004-opaque-hashed-qr-tickets.md)).
5. **Idempotency keys** for registration ([ADR 0005](docs/decisions/0005-idempotency-keys.md)).
6. **Parameterized SQL repositories** instead of an ORM ([ADR 0006](docs/decisions/0006-raw-sql-repositories.md)).
7. **Offline batch forecasting**: no Python in the request path ([ADR 0007](docs/decisions/0007-offline-batch-forecasting.md)).

## Repository layout

```
apps/
  web/src/{pages,components,hooks,api,auth}/      React + Vite + Tailwind SPA
  api/src/{routes,middleware,controllers,services,repositories,validation,config}/
  worker/src/{jobs,outbox,notifications}/        BullMQ worker
packages/shared/                                  state machines, KPI formulas, ids, socket events
database/{migrations,seeds,analytics_queries.sql}
analytics/{notebooks/01_eda.ipynb, src/{generate_data,etl,features,train,evaluate}.py, tests/, requirements.txt}
tests/{integration,e2e,load}/
docs/{architecture,api,decisions,security}/
.github/workflows/ci.yml · docker-compose.yml · .env.example
```

## Local setup

Prerequisites: **Node.js 22** (`.nvmrc`; ≥ 20.11 works), **Docker** (for MySQL 8.4 and Redis 7), and **Python 3.11** for the analytics part only.

```bash
cp .env.example .env          # then set JWT_ACCESS_SECRET and TICKET_SECRET to long random strings
docker compose up -d mysql redis
npm ci
npm run db:migrate
npm run db:seed
npm run dev                   # API :4000, worker, web :5173
```

Open http://localhost:5173.

* If port 3306 is already used on your machine, set `DATABASE_PORT=3307` in `.env` before `docker compose up` (Compose maps the host port from it).
* `docker compose --profile full up` also builds and runs the API and worker containers.
* `npm run db:seed -- --reset` wipes and recreates the demo data. Event dates are relative to the moment you seed.

### Seeded accounts

All use the password `EventFlow!2026` (local demo data only).

| Account | Role |
|---|---|
| `admin@northbridge.test` | Administrator (Northbridge University Events Office) |
| `organizer@northbridge.test` | Organizer (Northbridge University Events Office) |
| `staff@northbridge.test` | Check-in staff, assigned to Northbridge events |
| `participant@northbridge.test` | Participant with tickets |
| `organizer@harborview.test` | Organizer + admin of a second tenant (isolation demo) |
| `guest@example.test` | Participant outside the allowed email domain |
| `student001…140@northbridge.test` | Synthetic participants |

## Scripts

| Command | Purpose |
|---|---|
| `npm run dev` | API, worker and web with reload |
| `npm run lint` | ESLint (flat config) |
| `npm run test` | Unit + integration tests |
| `npm run test:unit` | Pure logic: eligibility, transitions, capacity, token hashing, permissions, KPI formulas, CSV safety |
| `npm run test:integration` | Supertest + real MySQL (`eventflow_test`) + Redis: auth, validation, ownership, rollback, concurrency, security, worker, analytics SQL |
| `npm run test:e2e` | Playwright: organizer publishes → participant registers → ticket → staff check-in → organizer analytics |
| `npm run test:load` | k6 scenarios + index benchmark; writes `tests/load/results/summary.json` and charts |
| `npm run build` | Production build of the web app |
| `npm run db:migrate` / `db:seed` | Forward-only migrations / demo data |
| `npm run db:forecast` | Train and publish forecasts to MySQL (needs the analytics venv below) |

### Analytics and optional ML

```bash
cd analytics
python3.11 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m src.generate_data     # seeded synthetic dataset (data/raw, git-ignored)
.venv/bin/python -m src.etl               # validation, cleaning, aggregates, data-quality report
.venv/bin/python -m src.train             # baseline, Ridge, Random Forest, no-show classifier + evaluation report
.venv/bin/python -m pytest                # ETL schema, leakage, deterministic split, model contract
```

## Measured results

Measured on one laptop (Apple M5, 16 GB; API, MySQL, Redis and the load generator on the same machine). Full method, dataset and plans: [performance report](docs/architecture/performance-report.md).

* **200 users for 100 seats**: 100 confirmed, 96 waitlisted, 4 connection-level failures at the TCP layer (they never reached the API), 0 overbooking. p95 843.5 ms, because all 200 requests serialize on one seat counter by design.
* **Duplicate scans**: 250 concurrent scans → 101 admissions for 101 tickets, 149 duplicates detected, 0 errors.
* **Mixed traffic**: 100 req/s for 60 s (6,000 requests), 0 errors; p95 catalog 2.1 ms, event detail 4.2 ms, registration 10.4 ms.
* **Indexes** (20k events, 200k registrations, 100k audit rows): audit search p95 0.48 ms with `ix_audit_org_time` vs 14.7 ms without; catalog page 0.32 ms vs 4.86 ms.
* **Catalog cache**: p95 3.5 ms (Redis hit) vs 5.8 ms (MySQL).

Analytics (seeded **synthetic** data, not real-world accuracy): on 97 held-out events, Ridge MAE 7.17 and Random Forest 7.47 vs baseline 7.64. Bootstrap 95% intervals for the improvement include 0, so neither model is distinguishable from the baseline. The 80% conformal interval reached 78.4% test coverage. See [evaluation.md](analytics/reports/evaluation.md).

## Screenshots

| | |
|---|---|
| ![Catalog](docs/screenshots/01-catalog.png) Public catalog | ![Event](docs/screenshots/02-event-detail.png) Event detail & eligibility |
| ![Tickets](docs/screenshots/03-participant-tickets.png) Participant tickets | ![Organizer](docs/screenshots/04-organizer-dashboard.png) Organizer dashboard |
| ![Registrations](docs/screenshots/06-registration-manager.png) Registration manager | ![Check-in](docs/screenshots/07-checkin-console.png) Staff check-in console |
| ![Admin](docs/screenshots/08-admin-console.png) Admin console | ![Analytics](docs/screenshots/05-organizer-analytics.png) Organizer analytics |

## Deployment

* **Frontend**: Vercel, from `apps/web` (`vercel.json` adds SPA rewrites and security headers). Set `VITE_API_URL`.
* **API + worker**: two long-lived processes from `apps/api/Dockerfile` and `apps/worker/Dockerfile` on any container host. Run `npm run db:migrate` as a release step.
* **MySQL + Redis**: managed services with TLS (`DATABASE_SSL=true`) and private networking.
* **CI** ([`ci.yml`](.github/workflows/ci.yml)): lint, unit tests and build; integration + E2E against MySQL and Redis service containers; Python tests. The deploy job runs only on `main` behind a protected `production` environment and only when deployment secrets are configured.

Not done: no public deployment is live (it needs hosting accounts), and no demo video was recorded.

## Limitations

* Single-region, single-database design; horizontal API scaling is designed for (Redis adapter, shared limits) but not load-tested.
* No MFA or email verification; emails are logged as JSON unless `SMTP_URL` is set.
* Forecasts are advisory and trained on synthetic data. They never affect admission.
