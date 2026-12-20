import { query, one } from './base.js';

/** Status counts plus the inputs of every KPI definition in blueprint 14. */
export const eventCounts = (conn, eventId) =>
  one(
    conn,
    `SELECT
        COUNT(*)                                                    AS registrations,
        SUM(r.status = 'CONFIRMED')                                 AS confirmed_active,
        SUM(r.status = 'CHECKED_IN')                                AS checked_in,
        SUM(r.status = 'WAITLISTED')                                AS waitlisted,
        SUM(r.status = 'OFFERED')                                   AS offered,
        SUM(r.status = 'CANCELLED')                                 AS cancelled,
        SUM(r.status = 'EXPIRED')                                   AS expired,
        (SELECT COUNT(DISTINCT h.registration_id) FROM registration_history h
           JOIN registrations r2 ON r2.id = h.registration_id
          WHERE r2.event_id = ? AND h.new_status = 'WAITLISTED')    AS waitlisted_ever,
        (SELECT COUNT(DISTINCT h.registration_id) FROM registration_history h
           JOIN registrations r2 ON r2.id = h.registration_id
          WHERE r2.event_id = ? AND h.old_status = 'OFFERED' AND h.new_status = 'CONFIRMED') AS waitlist_converted,
        SUM(r.status IN ('CONFIRMED','CHECKED_IN')
            OR (r.status = 'CANCELLED' AND EXISTS (SELECT 1 FROM registration_history h
                 WHERE h.registration_id = r.id AND h.new_status = 'CONFIRMED'))) AS confirmed_ever
       FROM registrations r WHERE r.event_id = ?`,
    [eventId, eventId, eventId],
  );

/**
 * Daily series with missing calendar days filled (recursive CTE) before the row-based
 * 7-day window, as required by blueprint 14.
 */
export const dailySeries = (conn, eventId, fromDate, toDate) =>
  query(
    conn,
    `WITH RECURSIVE calendar (d) AS (
        SELECT CAST(? AS DATE)
        UNION ALL
        SELECT d + INTERVAL 1 DAY FROM calendar WHERE d < CAST(? AS DATE)
     ),
     regs AS (
        SELECT DATE(created_at) AS d, COUNT(*) AS n FROM registrations WHERE event_id = ? GROUP BY DATE(created_at)
     ),
     cancels AS (
        SELECT DATE(cancelled_at) AS d, COUNT(*) AS n FROM registrations
         WHERE event_id = ? AND cancelled_at IS NOT NULL GROUP BY DATE(cancelled_at)
     ),
     cis AS (
        SELECT DATE(c.checked_in_at) AS d, COUNT(*) AS n FROM checkins c
          JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ? GROUP BY DATE(c.checked_in_at)
     )
     SELECT DATE_FORMAT(cal.d, '%Y-%m-%d') AS metric_date,
            COALESCE(regs.n, 0)    AS registrations,
            COALESCE(cancels.n, 0) AS cancellations,
            COALESCE(cis.n, 0)     AS checkins,
            SUM(COALESCE(regs.n, 0)) OVER (ORDER BY cal.d ROWS BETWEEN 6 PRECEDING AND CURRENT ROW) AS registrations_7d,
            SUM(COALESCE(regs.n, 0)) OVER (ORDER BY cal.d ROWS UNBOUNDED PRECEDING) AS registrations_cumulative
       FROM calendar cal
       LEFT JOIN regs ON regs.d = cal.d
       LEFT JOIN cancels ON cancels.d = cal.d
       LEFT JOIN cis ON cis.d = cal.d
      ORDER BY cal.d`,
    [fromDate, toDate, eventId, eventId, eventId],
  );

export const activityBounds = (conn, eventId) =>
  one(
    conn,
    `SELECT MIN(x.t) AS first_at, MAX(x.t) AS last_at FROM (
        SELECT created_at AS t FROM registrations WHERE event_id = ?
        UNION ALL SELECT cancelled_at FROM registrations WHERE event_id = ? AND cancelled_at IS NOT NULL
        UNION ALL SELECT c.checked_in_at FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?
     ) x`,
    [eventId, eventId, eventId],
  );

export const hourlyCheckins = (conn, eventId) =>
  query(
    conn,
    `SELECT DATE_FORMAT(c.checked_in_at, '%Y-%m-%dT%H:00:00Z') AS hour, COUNT(*) AS checkins
       FROM checkins c JOIN registrations r ON r.id = c.registration_id
      WHERE r.event_id = ? GROUP BY hour ORDER BY hour`,
    [eventId],
  );

export const latestForecast = (conn, eventId) =>
  one(
    conn,
    `SELECT f.as_of, f.predicted_count, f.lower_bound, f.upper_bound, f.data_source,
            m.model_name, m.version, m.training_cutoff, m.metrics_json
       FROM attendance_forecasts f JOIN model_registry m ON m.id = f.model_id
      WHERE f.event_id = ? ORDER BY f.as_of DESC, f.id DESC LIMIT 1`,
    [eventId],
  );

/** Idempotent derived-metric refresh (re-running yields the same rows). */
export const refreshDailyMetrics = (conn, eventId) =>
  query(
    conn,
    `INSERT INTO event_daily_metrics (event_id, metric_date, registrations, cancellations, checkins, refreshed_at)
     SELECT ?, d, SUM(regs), SUM(cancels), SUM(cis), UTC_TIMESTAMP(3) FROM (
        SELECT DATE(created_at) AS d, 1 AS regs, 0 AS cancels, 0 AS cis FROM registrations WHERE event_id = ?
        UNION ALL
        SELECT DATE(cancelled_at), 0, 1, 0 FROM registrations WHERE event_id = ? AND cancelled_at IS NOT NULL
        UNION ALL
        SELECT DATE(c.checked_in_at), 0, 0, 1 FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?
     ) x GROUP BY d
     ON DUPLICATE KEY UPDATE registrations = VALUES(registrations), cancellations = VALUES(cancellations),
                             checkins = VALUES(checkins), refreshed_at = VALUES(refreshed_at)`,
    [eventId, eventId, eventId, eventId],
  );
