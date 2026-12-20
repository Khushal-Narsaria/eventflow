# EventFlow architecture

## System overview

```mermaid
flowchart LR
  subgraph Browser
    WEB["React + Vite SPA<br/>TanStack Query, React Router<br/>(Vercel static hosting)"]
  end
  subgraph API_HOST["Container host"]
    API["Express API<br/>Zod validation, RBAC,<br/>services / repositories"]
    WS["Socket.IO<br/>(same process, Redis adapter)"]
    WORKER["BullMQ worker<br/>email, offer expiry,<br/>waitlist promotion, CSV exports"]
  end
  MYSQL[("MySQL 8 InnoDB<br/>source of truth")]
  REDIS[("Redis<br/>queues, cache, rate limits,<br/>pub/sub")]
  PY["Python analytics<br/>Pandas, scikit-learn<br/>(offline batch)"]

  WEB -- "HTTPS JSON, bearer access token" --> API
  WEB -- "HttpOnly refresh cookie + CSRF header" --> API
  WEB <-- "authorized event rooms" --> WS
  API -- "transactions, row locks" --> MYSQL
  API -- "catalog cache, rate-limit counters" --> REDIS
  API -- "outbox rows in the same transaction" --> MYSQL
  WORKER -- "polls outbox, idempotent jobs" --> MYSQL
  WORKER <-- "jobs (jobId = outbox id)" --> REDIS
  WORKER -- "Redis emitter: occupancy updates" --> WS
  PY -- "read-only snapshot / writes attendance_forecasts" --> MYSQL
```

| Layer | Responsibility |
|---|---|
| `apps/web` | Public catalog, participant tickets, organizer editor/dashboard/analytics, staff check-in console, admin console. Route guards are UX only: the API authorizes every request. |
| `apps/api` | `routes` (HTTP wiring) → `middleware` (auth, CSRF, rate limits, validation, errors) → `controllers` (serialization) → `services` (business rules, authorization, transactions) → `repositories` (parameterized SQL). |
| `apps/worker` | Transactional-outbox publisher, job handlers, notification dedupe, report exports, scheduled sweeps. |
| `packages/shared` | State machines, KPI formulas, prefixed IDs, socket event names: shared by API, worker and web. |
| `database` | Forward-only SQL migrations, deterministic seed, analytics SQL. |
| `analytics` | Synthetic data generator, ETL, EDA notebook, attendance forecasting and evaluation. |

## Core invariants and how they are enforced

| Invariant | Mechanism |
|---|---|
| Never more confirmed + held seats than capacity | `capacity_counters` row locked `FOR UPDATE` inside the registration transaction; `CHECK (confirmed_count + held_count <= capacity)` as a last line of defence |
| One registration per user per event | `UNIQUE (event_id, user_id)`; duplicate-key races are converted into the original outcome (200) |
| Retried clicks do not create duplicates | `Idempotency-Key` stored in `idempotency_keys` with the request hash and result |
| A ticket admits once | `checkins.registration_id` unique; registration row locked during check-in; replays return the existing check-in |
| Waitlist is FIFO and offers expire once | `waitlist_entries(event_id, status, queued_at, id)` index; offer expiry and promotion run under the counter lock and are idempotent |
| Edits never overwrite each other | `events.version` optimistic concurrency → 409 on stale writes |
| Side effects are not lost or duplicated | Outbox row written in the same transaction; jobs use `jobId = outbox-<id>`; notifications dedupe on `dedupe_key` |
| Audit cannot be rewritten | `audit_logs` UPDATE/DELETE rejected by triggers (migration 004) |

Lock order everywhere: `capacity_counters` → `events` → `registrations` → `tickets`. Deadlocks and lock-wait timeouts are retried a bounded number of times (`withTransaction`).

## Registration transaction

```mermaid
sequenceDiagram
  participant P as Participant
  participant A as API
  participant DB as MySQL
  P->>A: POST /events/evt_1/register (Idempotency-Key)
  A->>DB: BEGIN
  A->>DB: SELECT ... FROM idempotency_keys (replay?)
  A->>DB: SELECT ... FROM capacity_counters WHERE event_id=1 FOR UPDATE
  A->>DB: SELECT event (status, window, domain rule)
  alt seat free (confirmed + held < capacity)
    A->>DB: INSERT registration CONFIRMED, UPDATE counter, INSERT ticket (salt + hash)
  else full
    A->>DB: INSERT registration WAITLISTED, INSERT waitlist_entries
  end
  A->>DB: INSERT registration_history, outbox_events, idempotency_keys
  A->>DB: COMMIT
  A-->>P: 201 {status} (200 on replay)
```

## Check-in flow

1. Staff device scans the QR (opaque bearer token, no PII) or types the manual code.
2. API checks the staff assignment for the event, hashes the token and looks it up (`tickets.token_hash`).
3. In one transaction: lock the registration, return the existing check-in if present (200 `ALREADY_CHECKED_IN`), otherwise insert the check-in, mark the ticket USED and the registration CHECKED_IN, write history and an outbox event (201).
4. The occupancy count is pushed to the event's Socket.IO room; only managers and assigned staff may join that room.

## Entity-relationship diagram

```mermaid
erDiagram
  organizations ||--o{ memberships : has
  users ||--o{ memberships : holds
  organizations ||--o{ events : owns
  users ||--o{ events : "owner"
  events ||--o{ event_staff : assigns
  users ||--o{ event_staff : "staff"
  events ||--o{ sessions : agenda
  events ||--|| capacity_counters : "seat counter"
  events ||--o{ registrations : receives
  users ||--o{ registrations : makes
  registrations ||--o| waitlist_entries : queued
  registrations ||--o| tickets : issued
  registrations ||--o| checkins : "admitted once"
  tickets ||--o| checkins : scanned
  users ||--o{ checkins : "staff"
  registrations ||--o{ registration_history : transitions
  users ||--o{ refresh_sessions : sessions
  users ||--o{ idempotency_keys : keys
  users ||--o{ notifications : receives
  organizations ||--o{ report_jobs : exports
  events ||--o{ report_jobs : about
  events ||--o{ event_daily_metrics : "daily aggregates"
  events ||--o{ attendance_forecasts : forecasts
  model_registry ||--o{ attendance_forecasts : produced

  events {
    bigint id PK
    bigint org_id FK
    bigint owner_id FK
    enum category
    enum location_type
    varchar timezone
    enum status
    datetime starts_at
    datetime registration_open_at
    datetime registration_close_at
    int capacity
    int version
  }
  capacity_counters {
    bigint event_id PK
    int capacity
    int confirmed_count
    int held_count
  }
  registrations {
    bigint id PK
    bigint event_id FK
    bigint user_id FK
    enum status
    datetime created_at
    datetime cancelled_at
    int version
  }
  waitlist_entries {
    bigint id PK
    bigint registration_id FK
    bigint event_id FK
    datetime queued_at
    enum status
    datetime offer_expires_at
  }
  tickets {
    bigint id PK
    bigint registration_id FK
    char token_hash UK
    char token_salt
    enum status
  }
  checkins {
    bigint id PK
    bigint registration_id FK,UK
    bigint ticket_id FK
    bigint staff_id FK
    enum method
    varchar exception_reason
  }
```

Not shown as relationships: `outbox_events` (polled by the worker), `audit_logs` (append-only; `org_id`, `actor_id` are informational so history survives account deletion), `schema_migrations`.

Indexes added beyond keys (migration 003): `ix_reg_event_status`, `ix_events_org_start`, `ix_wait_queue`, `ix_audit_org_time` (blueprint), plus `ix_wait_event_queue` (per-event FIFO head) and `ix_events_status_start` (public catalog). Their effect is measured in [performance-report.md](performance-report.md).

## Real-time channels

* Clients connect with the access token in the Socket.IO handshake; the server re-loads the user from MySQL.
* `event:subscribe` with an event id joins `event:<id>` only if the caller manages the event or is assigned staff.
* Messages: `event:checkin` (count, time, method) and `event:occupancy` (confirmed/held/waitlist). The worker emits through the Redis emitter, so several API instances can share rooms through the Redis adapter.

## Background jobs

| Job | Trigger | Idempotency |
|---|---|---|
| Outbox publish | every 500 ms | `jobId = outbox-<id>`; `published_at` set after enqueue; re-publishing after a crash is a no-op |
| Notifications (confirmation, waitlist, offer, expiry, cancellation) | outbox events | `INSERT IGNORE` on `dedupe_key`, send, then `sent_at` (a crash between insert and send is completed on retry) |
| Waitlist promotion | cancellation / expiry / 60 s sweep | runs under the counter lock; only fills free seats |
| Offer expiry | 30 s schedule | `UPDATE ... WHERE status = 'OFFERED' AND offer_expires_at <= now` under the counter lock |
| Report export | `POST /reports` | keyset pages of 500 rows, formula-injection guard; finished jobs are skipped on redelivery; artifacts expire |
| Daily metrics refresh | 10 min schedule | `INSERT ... ON DUPLICATE KEY UPDATE` over the same day buckets |

Retries: 5 attempts with exponential backoff. The admin console's exceptions tab lists manual check-in exceptions, failed report exports and the pending-outbox backlog.

## Deployment and operations

| Component | Plan |
|---|---|
| Frontend | Vercel static build (`apps/web/vercel.json`: SPA rewrite, security headers, CSP). `VITE_API_URL` points at the API origin. |
| API + worker | Two long-lived container processes from `apps/api/Dockerfile` and `apps/worker/Dockerfile` (compose profile `full` runs both locally). |
| MySQL + Redis | Managed services with TLS (`DATABASE_SSL=true`) and private networking in production; Docker for development. |
| Secrets | Environment variables only (`.env.example` lists them); nothing secret is committed. |
| CI | `.github/workflows/ci.yml`: lint, unit, integration (MySQL + Redis service containers), web build, Playwright E2E, analytics tests; deploy job only on the approved branch. |

Operations notes:

* **Health**: `/health` (liveness) and `/health/ready` (MySQL + Redis) for the orchestrator; `/metrics` exposes request latency histograms, pool usage, queue depth and outbox backlog.
* **Migrations**: run `npm run db:migrate` as a release step before starting new API/worker versions; migrations are forward-only and additive, so the previous version keeps working during a rollout.
* **Logs**: structured JSON (pino) with request ids; authorization headers, cookies, passwords and ticket tokens are redacted.
* **Backups**: daily logical backup (`mysqldump --single-transaction --routines --triggers`) plus binlog retention for point-in-time recovery; restore drill: load the dump into a scratch instance, run `npm run db:migrate` (no-op expected) and `npm run test:integration` against it.
* **Rollback**: redeploy the previous image; because migrations are additive no schema rollback is required. Feature-level rollback of a bad migration is a new forward migration.
