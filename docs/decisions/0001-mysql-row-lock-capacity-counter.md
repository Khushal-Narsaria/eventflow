# 0001 Enforce capacity with a locked counter row in MySQL

**Context.** Hundreds of people may try to register for the last seats at the same moment. Counting rows (`SELECT COUNT(*) … ; INSERT`) races under concurrency, and a Redis counter would make Redis, not the database, the source of truth for admissions.

**Decision.** Each event has one `capacity_counters` row (`capacity`, `confirmed_count`, `held_count`). The registration transaction locks it with `SELECT … FOR UPDATE`, decides "confirm or waitlist" from `confirmed + held < capacity`, and updates it in the same transaction as the registration row. A `CHECK (confirmed_count + held_count <= capacity)` constraint and `UNIQUE (event_id, user_id)` are the final guards. All code paths lock in the same order (counter → event → registration → ticket); deadlocks and lock-wait timeouts are retried with jittered backoff a bounded number of times.

**Consequences.** Correct under any interleaving (tested with 200 concurrent users for 100 seats, in-process and over HTTP). Writes to one event serialize on one row; that is acceptable for event sizes in scope (see the performance report) and different events never contend. Held seats for waitlist offers count against capacity, so an offer cannot be oversold.
