// Operational tables: outbox, audit, idempotency, notifications, reports.
import { redact } from '@eventflow/shared';
import { query, one, limitSql } from './base.js';

// ----- transactional outbox -----
export async function enqueueOutbox(conn, type, payload) {
  const res = await query(conn, 'INSERT INTO outbox_events (type, payload_json) VALUES (?, ?)', [type, JSON.stringify(payload)]);
  return res.insertId;
}

// ----- append-only audit log -----
export const insertAudit = (conn, { orgId, actorId, action, resourceType, resourceId, requestId, metadata }) =>
  query(
    conn,
    `INSERT INTO audit_logs (org_id, actor_id, action, resource_type, resource_id, request_id, metadata_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      orgId ?? null,
      actorId ?? null,
      action,
      resourceType,
      resourceId ?? null,
      requestId ?? null,
      metadata ? JSON.stringify(redact(metadata)) : null,
    ],
  );

export async function listAudit(conn, { orgIds, action, beforeId, limit }) {
  const where = [`a.org_id IN (${orgIds.map(() => '?').join(',')})`];
  const params = [...orgIds];
  if (action) {
    where.push('a.action = ?');
    params.push(action);
  }
  if (beforeId) {
    where.push('a.id < ?');
    params.push(beforeId);
  }
  return query(
    conn,
    `SELECT a.id, a.org_id, a.actor_id, u.display_name AS actor_name, a.action, a.resource_type, a.resource_id,
            a.request_id, a.metadata_json, a.timestamp
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
      WHERE ${where.join(' AND ')} ORDER BY a.id DESC LIMIT ${limitSql(limit + 1)}`,
    params,
  );
}

// ----- idempotency keys -----
export const findIdempotencyKey = (conn, { userId, scope, key }) =>
  one(
    conn,
    `SELECT id, request_hash, result_id FROM idempotency_keys
      WHERE user_id = ? AND scope = ? AND idem_key = ? AND expires_at > UTC_TIMESTAMP(3)`,
    [userId, scope, key],
  );

export const insertIdempotencyKey = (conn, { userId, scope, key, requestHash, resultId }) =>
  query(
    conn,
    `INSERT INTO idempotency_keys (user_id, scope, idem_key, request_hash, result_id, expires_at)
     VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3) + INTERVAL 24 HOUR)`,
    [userId, scope, key, requestHash, resultId],
  );

// ----- notifications -----
export const listNotifications = (conn, userId) =>
  query(
    conn,
    `SELECT id, type, payload_json, read_at, sent_at, created_at FROM notifications
      WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 50`,
    [userId],
  );

export async function markNotificationRead(conn, id, userId) {
  const res = await query(conn, 'UPDATE notifications SET read_at = COALESCE(read_at, UTC_TIMESTAMP(3)) WHERE id = ? AND user_id = ?', [id, userId]);
  return res.affectedRows === 1;
}

// ----- report jobs -----
export async function insertReportJob(conn, { orgId, eventId, requestedBy, type }) {
  const res = await query(conn, 'INSERT INTO report_jobs (org_id, event_id, requested_by, type) VALUES (?, ?, ?, ?)', [
    orgId,
    eventId,
    requestedBy,
    type,
  ]);
  return res.insertId;
}

export const findReportJob = (conn, id) =>
  one(
    conn,
    `SELECT id, org_id, event_id, requested_by, type, status, artifact_key, row_count, error, created_at, completed_at, expires_at
       FROM report_jobs WHERE id = ?`,
    [id],
  );

// ----- operational exceptions for the admin console -----
export const listManualCheckins = (conn, orgIds) =>
  query(
    conn,
    `SELECT c.id, c.registration_id, c.checked_in_at, c.exception_reason, e.id AS event_id, e.title AS event_title,
            s.display_name AS staff_name
       FROM checkins c JOIN registrations r ON r.id = c.registration_id JOIN events e ON e.id = r.event_id
       JOIN users s ON s.id = c.staff_id
      WHERE c.method = 'MANUAL' AND e.org_id IN (${orgIds.map(() => '?').join(',')})
      ORDER BY c.checked_in_at DESC LIMIT 100`,
    orgIds,
  );

export const listFailedReports = (conn, orgIds) =>
  query(
    conn,
    `SELECT id, event_id, type, status, error, created_at FROM report_jobs
      WHERE status = 'FAILED' AND org_id IN (${orgIds.map(() => '?').join(',')}) ORDER BY created_at DESC LIMIT 50`,
    orgIds,
  );

export const countPendingOutbox = async (conn) =>
  (await one(conn, 'SELECT COUNT(*) AS n FROM outbox_events WHERE published_at IS NULL')).n;
