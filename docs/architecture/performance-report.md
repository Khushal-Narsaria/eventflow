# Performance report

All numbers below were **measured** by `npm run test:load` on 2026-12-20. Raw output: [`tests/load/results/summary.json`](../../tests/load/results/summary.json) and the per-scenario k6 exports in the same folder. Scripts: [`tests/load/`](../../tests/load/). Nothing here is extrapolated. Re-running on other hardware will give different absolute values.

## Environment

| Item | Value |
|---|---|
| Machine | Apple M5 (10 cores), 16 GB RAM, macOS (Darwin 27.3.0, arm64) |
| Topology | Load generator, API, MySQL and Redis on the **same laptop** (MySQL and Redis in Docker Desktop) |
| Runtime | Node.js v24.14.1, one API process, MySQL pool size 20 |
| Datastores | MySQL 8.4.13 (InnoDB), Redis 7.4.12 |
| Load tool | k6 0.54.0 (`grafana/k6` Docker image) |
| Rate limiting | Disabled for the load run only (it is verified separately in `tests/integration/auth.test.js`) |
| TCP listen backlog | `kern.ipc.somaxconn = 128` (macOS default) |

## Dataset

Built deterministically by `tests/load/prepare.js` in the disposable `eventflow_test` database:

| Table | Rows |
|---|---|
| events | 20,052 (25% of the 20,000 background events published) |
| registrations | 200,300 |
| waitlist_entries | 25,080 |
| audit_logs | 100,000 |
| users | 5,631 |

## Concurrency scenarios

Correctness is checked in MySQL after every scenario: overbooked events, counter/row mismatches, double check-ins and duplicate registrations. **All four checks were 0 after every scenario.**

### 1. 200 users race for 100 seats (all requests released at once)

| Metric | Value |
|---|---|
| Requests | 200 (200 concurrent virtual users, one request each) |
| Outcome | **100 CONFIRMED**, 96 WAITLISTED, 4 transport errors |
| Database afterwards | 100 CONFIRMED, 96 WAITLISTED, counter = 100, no overbooking |
| Latency (register) | p50 549.9 ms · p95 843.5 ms · p99 856.8 ms · max 863.1 ms |

The 4 transport errors were `EOF`s on the TCP connection. They occurred while 200 brand-new connections were opened in the same instant through Docker Desktop's port forwarder, and the host backlog is 128. Those requests never reached the API: no row exists for them, and every request that reached the API succeeded. The latency is dominated by queueing, since all 200 transactions serialize on one capacity-counter row by design. The same 200-for-100 experiment also runs in-process in `tests/integration/concurrency.test.js` (exactly 100 confirmed / 100 waitlisted, no transport layer involved).

### 2. Simultaneous duplicate scans

50 devices scan **one** ticket at the same moment, then 100 other tickets are each scanned by two devices at once (250 requests).

| Metric | Value |
|---|---|
| Admitted (201) | **101**, exactly one per ticket |
| Detected duplicates (200 `ALREADY_CHECKED_IN`) | 149 |
| Errors | 0 |
| Check-in rows in MySQL | 101 for 101 distinct tickets |
| Latency (scan) | p50 97.7 ms · p95 130.7 ms · p99 131.9 ms |

### 3. Mixed reads and writes

Constant arrival rate of 100 requests/s for 60 s (6,000 requests). Mix: 40% public catalog, 20% event detail, 10% "my registrations", 10% organizer analytics, 20% registrations spread over 50 events.

| Endpoint | p50 | p95 | p99 | max |
|---|---|---|---|---|
| catalog | 1.1 ms | 2.1 ms | 2.7 ms | 34.1 ms |
| event detail | 3.2 ms | 4.2 ms | 5.5 ms | 26.6 ms |
| my registrations | 3.1 ms | 3.8 ms | 4.2 ms | 7.5 ms |
| organizer analytics | 5.8 ms | 7.6 ms | 9.4 ms | 60.3 ms |
| register (write) | 7.3 ms | 10.4 ms | 13.0 ms | 74.7 ms |

Throughput held at 99.9 requests/s with 0 errors and 0 dropped iterations. This scenario was run at a fixed offered load; it does not establish a maximum throughput.

![Mixed traffic latency](perf-mixed-latency.svg)

## Cache comparison: public catalog with and without Redis

100 requests/s for 30 s each. "With cache" repeats one query (served from Redis, `X-Cache: HIT`). "Without cache" uses a distinct `from` value per request, so every request is a cache miss served by MySQL.

| | p50 | p95 | p99 | Requests |
|---|---|---|---|---|
| With cache (HIT) | 2.5 ms | 3.5 ms | 4.0 ms | 2,992 hits |
| Without cache (MISS) | 4.4 ms | 5.8 ms | 6.4 ms | 3,010 misses |

0 errors in both phases. The cache only serves the public catalog listing; it is never used for admission decisions.

![Catalog cache](perf-catalog-cache.svg)

## Index comparison: same data, same session

`tests/load/index-benchmark.js` runs each query 200 times after 20 warm-up runs, once with `FORCE INDEX` and once with `IGNORE INDEX`. Nothing is dropped. Both variants returned identical result sets for every query (correctness check).

| Query | Index | p50 with | p95 with | p50 without | p95 without |
|---|---|---|---|---|---|
| Public catalog page | `ix_events_status_start` | 0.258 ms | 0.319 ms | 4.687 ms | 4.859 ms |
| Organizer event list | `ix_events_org_start` | 0.301 ms | 0.433 ms | 3.849 ms | 3.987 ms |
| Registration status counts | `ix_reg_event_status` | 0.293 ms | 0.373 ms | 0.588 ms | 0.638 ms |
| FIFO waitlist head | `ix_wait_event_queue` | 0.230 ms | 0.277 ms | 1.055 ms | 1.107 ms |
| Audit log search (7 days) | `ix_audit_org_time` | 0.369 ms | 0.481 ms | 14.389 ms | 14.726 ms |

![Index benchmark](perf-index-benchmark.svg)

### Execution plans (EXPLAIN ANALYZE, abridged)

**Public catalog**, with `ix_events_status_start`:
```
-> Limit: 13 row(s)  (actual time=0.0138..0.0341 rows=13 loops=1)
    -> Index range scan on events using ix_events_status_start over (status = 'PUBLISHED' AND '…' <= starts_at)
```
without it, a full scan plus filesort:
```
-> Limit: 13 row(s)  (actual time=5.91..5.91 rows=13 loops=1)
    -> Sort: events.starts_at, events.id, limit input to 13 row(s) per chunk
        -> Filter: (status = 'PUBLISHED') and (starts_at >= …)  (actual time=0.0323..5.5 rows=5068 loops=1)
            -> Table scan on events  (actual time=0.0118..3.82 rows=20052 loops=1)
```

**Organizer event list**, with `ix_events_org_start`: `Index lookup on events using ix_events_org_start (org_id=2) (reverse)` reads 20 rows. Without it: `Table scan on events` (20,052 rows) + sort.

**Registration status counts**, with `ix_reg_event_status`: `Covering index lookup … (event_id=20002)` + group aggregate. Without it: lookup through `uq_registration_event_user`, then a temporary table and sort.

**FIFO waitlist head**, with `ix_wait_event_queue`: `Covering index lookup on waitlist_entries using ix_wait_event_queue (event_id=4, status='WAITING')` reads 1 row. Without it, the optimizer falls back to `ix_wait_queue (status='WAITING')` (12,304 estimated rows) and filters by event.

**Audit log search**, with `ix_audit_org_time`: `Index range scan … over (org_id = 2 AND … <= timestamp) (reverse)` reads 50 rows. Without it: `Table scan on audit_logs` (100,000 rows) + sort.

The full plans for all ten variants are stored in `tests/load/results/summary.json` (`index_benchmark[*].with_index.plan` / `without_index.plan`).

## Correctness under load (definition of done)

| Requirement | Evidence |
|---|---|
| A registration cannot overbook capacity | rush scenario: 100 confirmed for 100 seats; `overbooked_events = 0` after every scenario; `tests/integration/concurrency.test.js` |
| A ticket cannot be checked in twice | 101 check-ins for 101 tickets from 250 concurrent scans; `double_checkins = 0`; integration test with 50 parallel scans |
| No duplicate registrations | `duplicate_registrations = 0`; integration test with 25 parallel requests from one user |
| Counters stay consistent | `counter_mismatches = 0` (counter equals the count of CONFIRMED + CHECKED_IN rows for every event) |

## Limitations

* One laptop runs everything, so the load generator competes with the API and databases for CPU. Absolute numbers would differ on separate hosts.
* One API process; horizontal scaling (Socket.IO Redis adapter, shared Redis rate limits) is designed for but was not load-tested.
* The 200-connection burst is limited by the host TCP backlog. Production deployments would sit behind a load balancer with keep-alive connections.
* These are fixed-load scenarios, not a capacity or soak test.
