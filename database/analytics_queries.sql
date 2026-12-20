-- EventFlow SQL analytics & operational KPIs (blueprint 14).
-- All queries are parameterized (?) and filter by organization or event ownership, exactly as the
-- API repositories do. KPI definitions:
--   Attendance rate       = checked-in confirmed registrants / eligible confirmed registrations at close
--   Capacity utilization  = unique check-ins / capacity
--   Cancellation rate     = cancelled registrations / registrations created (period = registration window)
--   Waitlist conversion   = waitlisted registrants who become confirmed / waitlisted registrants
--   Registration velocity = new registrations per day (or hour)
--   No-show rate          = eligible confirmed registrations without check-in / eligible confirmed registrations
-- "Eligible confirmed" = registrations whose final state is CONFIRMED or CHECKED_IN (cancelled,
-- expired and waitlisted rows are excluded). Results are checked against controlled fixtures in
-- tests/integration/analytics.test.js.

-- ---------------------------------------------------------------------------------------------
-- Q1. Event attendance summary for one organization (blueprint example)
-- ---------------------------------------------------------------------------------------------
SELECT e.id, e.title, e.capacity,
       COUNT(DISTINCT r.id) AS registrations,
       COUNT(DISTINCT c.id) AS checked_in,
       ROUND(100.0 * COUNT(DISTINCT c.id) /
             NULLIF(e.capacity, 0), 2) AS occupancy_pct
FROM events e
LEFT JOIN registrations r ON r.event_id = e.id
LEFT JOIN checkins c ON c.registration_id = r.id
WHERE e.org_id = ?
GROUP BY e.id, e.title, e.capacity;

-- ---------------------------------------------------------------------------------------------
-- Q2. Full KPI set per event for one organization
-- ---------------------------------------------------------------------------------------------
WITH reg AS (
  SELECT r.event_id,
         COUNT(*)                                                     AS registrations,
         SUM(r.status = 'CANCELLED')                                  AS cancelled,
         SUM(r.status IN ('CONFIRMED', 'CHECKED_IN'))                 AS eligible_confirmed,
         SUM(r.status = 'CHECKED_IN')                                 AS checked_in
    FROM registrations r
    JOIN events e ON e.id = r.event_id AND e.org_id = ?
   GROUP BY r.event_id
),
wl AS (
  SELECT w.event_id,
         COUNT(*)                     AS waitlisted_ever,
         SUM(w.status = 'ACCEPTED')   AS waitlist_converted
    FROM waitlist_entries w
    JOIN events e ON e.id = w.event_id AND e.org_id = ?
   GROUP BY w.event_id
)
SELECT e.id, e.title, e.category, e.capacity,
       COALESCE(reg.registrations, 0)                                                AS registrations,
       ROUND(reg.checked_in / NULLIF(reg.eligible_confirmed, 0), 4)                  AS attendance_rate,
       ROUND(reg.checked_in / NULLIF(e.capacity, 0), 4)                              AS capacity_utilization,
       ROUND(reg.cancelled / NULLIF(reg.registrations, 0), 4)                        AS cancellation_rate,
       ROUND(wl.waitlist_converted / NULLIF(wl.waitlisted_ever, 0), 4)               AS waitlist_conversion,
       ROUND((reg.eligible_confirmed - reg.checked_in) / NULLIF(reg.eligible_confirmed, 0), 4) AS no_show_rate,
       ROUND(reg.registrations /
             NULLIF(GREATEST(DATEDIFF(LEAST(e.registration_close_at, UTC_TIMESTAMP()), e.registration_open_at), 1), 0), 2)
                                                                                     AS registrations_per_day
  FROM events e
  LEFT JOIN reg ON reg.event_id = e.id
  LEFT JOIN wl  ON wl.event_id = e.id
 WHERE e.org_id = ? AND e.status <> 'DRAFT'
 ORDER BY e.starts_at DESC;

-- ---------------------------------------------------------------------------------------------
-- Q3. Rolling 7-day registration trend (blueprint example) over event_daily_metrics
--     event_daily_metrics is refreshed by the worker; it only holds days with activity, so Q4
--     fills missing calendar days before applying a ROWS-based window.
-- ---------------------------------------------------------------------------------------------
SELECT event_id, metric_date, registrations,
       SUM(registrations) OVER (PARTITION BY event_id
         ORDER BY metric_date ROWS BETWEEN 6 PRECEDING
         AND CURRENT ROW) AS registrations_7d
FROM event_daily_metrics
WHERE event_id = ?;

-- ---------------------------------------------------------------------------------------------
-- Q4. Rolling 7-day trend with missing calendar days filled (used by GET /events/:id/analytics)
--     params: from_date, to_date, event_id
-- ---------------------------------------------------------------------------------------------
WITH RECURSIVE calendar (d) AS (
  SELECT CAST(? AS DATE)
  UNION ALL
  SELECT d + INTERVAL 1 DAY FROM calendar WHERE d < CAST(? AS DATE)
)
SELECT cal.d                                         AS metric_date,
       COALESCE(m.registrations, 0)                  AS registrations,
       COALESCE(m.cancellations, 0)                  AS cancellations,
       COALESCE(m.checkins, 0)                       AS checkins,
       SUM(COALESCE(m.registrations, 0)) OVER (ORDER BY cal.d ROWS BETWEEN 6 PRECEDING AND CURRENT ROW)
                                                     AS registrations_7d
  FROM calendar cal
  LEFT JOIN event_daily_metrics m ON m.metric_date = cal.d AND m.event_id = ?
 ORDER BY cal.d;

-- ---------------------------------------------------------------------------------------------
-- Q5. Hourly check-in volume for one event (staffing the entrance)
-- ---------------------------------------------------------------------------------------------
SELECT DATE_FORMAT(c.checked_in_at, '%Y-%m-%d %H:00') AS hour_utc,
       COUNT(*)                                       AS checkins,
       SUM(c.method = 'MANUAL')                       AS manual_exceptions
  FROM checkins c
  JOIN registrations r ON r.id = c.registration_id
 WHERE r.event_id = ?
 GROUP BY hour_utc
 ORDER BY hour_utc;

-- ---------------------------------------------------------------------------------------------
-- Q6. Category comparison across an organization's completed events
-- ---------------------------------------------------------------------------------------------
SELECT e.category,
       COUNT(DISTINCT e.id)                                                         AS events,
       SUM(r.status = 'CHECKED_IN')                                                 AS checked_in,
       ROUND(SUM(r.status = 'CHECKED_IN') / NULLIF(SUM(r.status IN ('CONFIRMED','CHECKED_IN')), 0), 4) AS attendance_rate,
       ROUND(SUM(r.status = 'CANCELLED') / NULLIF(COUNT(r.id), 0), 4)               AS cancellation_rate
  FROM events e
  LEFT JOIN registrations r ON r.event_id = e.id
 WHERE e.org_id = ? AND e.status IN ('COMPLETED', 'ARCHIVED')
 GROUP BY e.category
 ORDER BY attendance_rate DESC;

-- ---------------------------------------------------------------------------------------------
-- Q7. Waitlist queue for one event in FIFO order with position (organizer view)
-- ---------------------------------------------------------------------------------------------
SELECT w.registration_id,
       w.status,
       w.queued_at,
       w.offer_expires_at,
       ROW_NUMBER() OVER (ORDER BY w.queued_at, w.id) AS queue_position
  FROM waitlist_entries w
 WHERE w.event_id = ? AND w.status IN ('WAITING', 'OFFERED')
 ORDER BY w.queued_at, w.id;

-- ---------------------------------------------------------------------------------------------
-- Q8. Forecast vs realized attendance (model monitoring, blueprint 16)
-- ---------------------------------------------------------------------------------------------
SELECT e.id, e.category, f.as_of, m.model_name, m.version, f.predicted_count,
       SUM(r.status = 'CHECKED_IN')                         AS actual_checkins,
       f.predicted_count - SUM(r.status = 'CHECKED_IN')     AS error
  FROM attendance_forecasts f
  JOIN model_registry m ON m.id = f.model_id
  JOIN events e ON e.id = f.event_id AND e.org_id = ? AND e.status IN ('COMPLETED', 'ARCHIVED')
  LEFT JOIN registrations r ON r.event_id = e.id
 WHERE f.id = (SELECT f2.id FROM attendance_forecasts f2 WHERE f2.event_id = e.id ORDER BY f2.as_of DESC, f2.id DESC LIMIT 1)
 GROUP BY e.id, e.category, f.as_of, m.model_name, m.version, f.predicted_count;

-- =============================================================================================
-- EXPLAIN examples (index strategy, blueprint 06). Captured output: docs/architecture/performance-report.md
-- =============================================================================================
-- Seat decision path: counter row lock by primary key.
EXPLAIN SELECT capacity, confirmed_count, held_count FROM capacity_counters WHERE event_id = 1 FOR UPDATE;
-- Roster / KPI counts: ix_reg_event_status(event_id, status).
EXPLAIN SELECT status, COUNT(*) FROM registrations WHERE event_id = 1 GROUP BY status;
-- Organizer dashboard: ix_events_org_start(org_id, starts_at).
EXPLAIN SELECT id, title, starts_at FROM events WHERE org_id = 1 ORDER BY starts_at DESC LIMIT 20;
-- FIFO promotion: ix_wait_event_queue(event_id, status, queued_at, id).
EXPLAIN SELECT id FROM waitlist_entries WHERE event_id = 1 AND status = 'WAITING' ORDER BY queued_at, id LIMIT 1 FOR UPDATE;
-- Global offer-expiry sweep: ix_wait_queue(status, queued_at, id).
EXPLAIN SELECT id FROM waitlist_entries WHERE status = 'OFFERED' ORDER BY queued_at, id LIMIT 100;
-- Audit search: ix_audit_org_time(org_id, timestamp).
EXPLAIN SELECT id, action FROM audit_logs WHERE org_id = 1 AND timestamp >= UTC_TIMESTAMP() - INTERVAL 7 DAY ORDER BY timestamp DESC LIMIT 50;
-- Public catalog: ix_events_status_start(status, starts_at, id).
EXPLAIN SELECT id, title FROM events WHERE status = 'PUBLISHED' AND starts_at >= UTC_TIMESTAMP() ORDER BY starts_at, id LIMIT 20;
