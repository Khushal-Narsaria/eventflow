# 0006 Parameterized SQL in repositories instead of an ORM

**Context.** Correctness depends on exact locking (`FOR UPDATE`), lock order, window functions, recursive CTEs and index-friendly queries, and the project should demonstrate SQL skills.

**Decision.** `mysql2` with placeholders only, behind a repository layer per aggregate. Services own transactions and pass the connection down. Identifiers that cannot be parameterized (`LIMIT`, sort direction) come from whitelists or validated integers.

**Consequences.** Every query is visible and EXPLAIN-able (see `database/analytics_queries.sql` and the performance report). More boilerplate than an ORM; mitigated by small, typed-by-convention repository functions and integration tests against a real MySQL.
