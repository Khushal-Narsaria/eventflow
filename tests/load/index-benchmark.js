// Query latency and plans with vs without each index, on the same data in the same session.
// "Without" uses IGNORE INDEX so nothing is dropped; result sets are compared for correctness.
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { pool, closePool } from '../../apps/api/src/config/db.js';

const RUNS = Number(process.env.BENCH_RUNS || 200);
const WARMUP = 20;

function pct(sorted, p) {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}

async function timeQuery(sql, params) {
  for (let i = 0; i < WARMUP; i += 1) await pool.query(sql, params);
  const t = [];
  for (let i = 0; i < RUNS; i += 1) {
    const s = performance.now();
    await pool.query(sql, params);
    t.push(performance.now() - s);
  }
  t.sort((a, b) => a - b);
  return { p50_ms: +pct(t, 50).toFixed(3), p95_ms: +pct(t, 95).toFixed(3), runs: RUNS };
}

async function plan(sql, params) {
  const [rows] = await pool.query(`EXPLAIN ANALYZE ${sql}`, params);
  return Object.values(rows[0])[0];
}

export async function runIndexBenchmark() {
  const [[ids]] = await pool.query(
    `SELECT (SELECT org_id FROM events WHERE title LIKE 'Bulk event%' ORDER BY id LIMIT 1) AS org,
            (SELECT event_id FROM waitlist_entries ORDER BY id LIMIT 1) AS wait_event,
            (SELECT event_id FROM registrations GROUP BY event_id ORDER BY COUNT(*) DESC, event_id LIMIT 1) AS reg_event`,
  );
  const cases = [
    {
      name: 'Public catalog page', index: 'ix_events_status_start', table: 'events',
      sql: (h) => `SELECT id, title, starts_at FROM events ${h} WHERE status = 'PUBLISHED' AND starts_at >= ? ORDER BY starts_at, id LIMIT 13`,
      params: [new Date()],
    },
    {
      name: 'Organizer event list', index: 'ix_events_org_start', table: 'events',
      sql: (h) => `SELECT id, title, starts_at FROM events ${h} WHERE org_id = ? ORDER BY starts_at DESC LIMIT 20`,
      params: [ids.org],
    },
    {
      name: 'Registration status counts', index: 'ix_reg_event_status', table: 'registrations',
      sql: (h) => `SELECT status, COUNT(*) AS n FROM registrations ${h} WHERE event_id = ? GROUP BY status ORDER BY status`,
      params: [ids.reg_event],
    },
    {
      name: 'FIFO waitlist head', index: 'ix_wait_event_queue', table: 'waitlist_entries',
      sql: (h) => `SELECT id FROM waitlist_entries ${h} WHERE event_id = ? AND status = 'WAITING' ORDER BY queued_at, id LIMIT 1`,
      params: [ids.wait_event],
    },
    {
      name: 'Audit log search (7 days)', index: 'ix_audit_org_time', table: 'audit_logs',
      sql: (h) => `SELECT id, action, timestamp FROM audit_logs ${h} WHERE org_id = ? AND timestamp >= UTC_TIMESTAMP() - INTERVAL 7 DAY ORDER BY timestamp DESC, id DESC LIMIT 50`,
      params: [ids.org],
    },
  ];
  const results = [];
  for (const c of cases) {
    const withSql = c.sql(`FORCE INDEX (${c.index})`);
    const withoutSql = c.sql(`IGNORE INDEX (${c.index})`);
    const [a] = await pool.query(withSql, c.params);
    const [b] = await pool.query(withoutSql, c.params);
    results.push({
      name: c.name,
      index: c.index,
      same_result: JSON.stringify(a) === JSON.stringify(b),
      rows_returned: a.length,
      with_index: { ...(await timeQuery(withSql, c.params)), plan: await plan(withSql, c.params) },
      without_index: { ...(await timeQuery(withoutSql, c.params)), plan: await plan(withoutSql, c.params) },
    });
  }
  return results;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runIndexBenchmark()
    .then((r) => console.log(JSON.stringify(r, null, 2)))
    .finally(closePool);
}
