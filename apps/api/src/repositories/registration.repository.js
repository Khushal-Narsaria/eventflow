import { query, one, likeTerm, limitSql } from './base.js';

// ----- capacity counters (the lock that serializes seat changes per event) -----
export const lockCounter = (conn, eventId) =>
  one(conn, 'SELECT event_id, capacity, confirmed_count, held_count FROM capacity_counters WHERE event_id = ? FOR UPDATE', [eventId]);

export const adjustCounter = (conn, eventId, { confirmed = 0, held = 0 }) =>
  query(
    conn,
    'UPDATE capacity_counters SET confirmed_count = confirmed_count + ?, held_count = held_count + ? WHERE event_id = ?',
    [confirmed, held, eventId],
  );

export const setCounterCapacity = (conn, eventId, capacity) =>
  query(conn, 'UPDATE capacity_counters SET capacity = ? WHERE event_id = ?', [capacity, eventId]);

// ----- registrations -----
const REG_COLUMNS = 'r.id, r.event_id, r.user_id, r.status, r.created_at, r.updated_at, r.cancelled_at, r.version';

export const findRegistration = (conn, id, { forUpdate = false } = {}) =>
  one(conn, `SELECT ${REG_COLUMNS} FROM registrations r WHERE r.id = ?${forUpdate ? ' FOR UPDATE' : ''}`, [id]);

export const findRegistrationByEventUser = (conn, eventId, userId) =>
  one(conn, `SELECT ${REG_COLUMNS} FROM registrations r WHERE r.event_id = ? AND r.user_id = ?`, [eventId, userId]);

export async function insertRegistration(conn, { eventId, userId, status }) {
  const res = await query(conn, 'INSERT INTO registrations (event_id, user_id, status) VALUES (?, ?, ?)', [eventId, userId, status]);
  return res.insertId;
}

/** Status change guarded by the expected current status (no double transitions). */
export async function transitionRegistration(conn, id, from, to, { cancelled = false } = {}) {
  const res = await query(
    conn,
    `UPDATE registrations SET status = ?, version = version + 1${cancelled ? ', cancelled_at = UTC_TIMESTAMP(3)' : ''}
      WHERE id = ? AND status = ?`,
    [to, id, from],
  );
  return res.affectedRows === 1;
}

export const insertHistory = (conn, { registrationId, oldStatus, newStatus, actorId, reason }) =>
  query(conn, 'INSERT INTO registration_history (registration_id, old_status, new_status, actor_id, reason) VALUES (?, ?, ?, ?, ?)', [
    registrationId,
    oldStatus ?? null,
    newStatus,
    actorId ?? null,
    reason ?? null,
  ]);

export const listHistory = (conn, registrationId) =>
  query(
    conn,
    `SELECT h.id, h.old_status, h.new_status, h.reason, h.occurred_at, u.display_name AS actor_name
       FROM registration_history h LEFT JOIN users u ON u.id = h.actor_id
      WHERE h.registration_id = ? ORDER BY h.occurred_at, h.id`,
    [registrationId],
  );

export const listRegistrationsForUser = (conn, userId) =>
  query(
    conn,
    `SELECT ${REG_COLUMNS}, e.title AS event_title, e.starts_at, e.ends_at, e.timezone, e.location, e.status AS event_status,
            e.cancellation_cutoff_hours, w.status AS waitlist_status, w.offer_expires_at, w.queued_at,
            CASE WHEN w.status = 'WAITING' THEN (
              SELECT COUNT(*) FROM waitlist_entries w2
               WHERE w2.event_id = w.event_id AND w2.status = 'WAITING'
                 AND (w2.queued_at < w.queued_at OR (w2.queued_at = w.queued_at AND w2.id <= w.id))
            ) END AS waitlist_position,
            t.id AS ticket_id, t.status AS ticket_status, c.checked_in_at
       FROM registrations r
       JOIN events e ON e.id = r.event_id
       LEFT JOIN waitlist_entries w ON w.registration_id = r.id
       LEFT JOIN tickets t ON t.registration_id = r.id
       LEFT JOIN checkins c ON c.registration_id = r.id
      WHERE r.user_id = ?
      ORDER BY e.starts_at DESC, r.id DESC`,
    [userId],
  );

export async function listRegistrationsForEvent(conn, eventId, { status, q, afterId, limit }) {
  const where = ['r.event_id = ?'];
  const params = [eventId];
  if (status) {
    where.push('r.status = ?');
    params.push(status);
  }
  if (q) {
    where.push('(u.email LIKE ? OR u.display_name LIKE ?)');
    params.push(likeTerm(q), likeTerm(q));
  }
  if (afterId) {
    where.push('r.id > ?');
    params.push(afterId);
  }
  return query(
    conn,
    `SELECT ${REG_COLUMNS}, u.display_name, u.email, w.status AS waitlist_status, w.offer_expires_at,
            t.status AS ticket_status, c.checked_in_at
       FROM registrations r
       JOIN users u ON u.id = r.user_id
       LEFT JOIN waitlist_entries w ON w.registration_id = r.id
       LEFT JOIN tickets t ON t.registration_id = r.id
       LEFT JOIN checkins c ON c.registration_id = r.id
      WHERE ${where.join(' AND ')}
      ORDER BY r.id
      LIMIT ${limitSql(limit + 1)}`,
    params,
  );
}

// ----- waitlist -----
export async function insertWaitlistEntry(conn, { registrationId, eventId }) {
  const res = await query(conn, 'INSERT INTO waitlist_entries (registration_id, event_id) VALUES (?, ?)', [registrationId, eventId]);
  return res.insertId;
}

export const findWaitlistByRegistration = (conn, registrationId, { forUpdate = false } = {}) =>
  one(
    conn,
    `SELECT id, registration_id, event_id, queued_at, status, offer_expires_at FROM waitlist_entries
      WHERE registration_id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
    [registrationId],
  );

/** FIFO head of an event's waitlist; locked so concurrent promoters cannot offer it twice. */
export const lockWaitlistHead = (conn, eventId) =>
  one(
    conn,
    `SELECT w.id, w.registration_id, w.event_id, r.user_id FROM waitlist_entries w
       JOIN registrations r ON r.id = w.registration_id
      WHERE w.event_id = ? AND w.status = 'WAITING'
      ORDER BY w.queued_at, w.id LIMIT 1 FOR UPDATE`,
    [eventId],
  );

export async function setWaitlistStatus(conn, id, from, to, { offerExpiresAt } = {}) {
  const res = await query(
    conn,
    `UPDATE waitlist_entries SET status = ?${offerExpiresAt !== undefined ? ', offer_expires_at = ?' : ''}
      WHERE id = ? AND status = ?`,
    offerExpiresAt !== undefined ? [to, offerExpiresAt, id, from] : [to, id, from],
  );
  return res.affectedRows === 1;
}

export const findExpiredOffers = (conn, limit = 100) =>
  query(
    conn,
    `SELECT id, registration_id, event_id FROM waitlist_entries
      WHERE status = 'OFFERED' AND offer_expires_at <= UTC_TIMESTAMP(3)
      ORDER BY offer_expires_at LIMIT ${limitSql(limit)}`,
  );

export const listUsersForEvent = (conn, eventId, statuses) =>
  query(
    conn,
    `SELECT r.id AS registration_id, r.user_id, r.status FROM registrations r
      WHERE r.event_id = ? AND r.status IN (${statuses.map(() => '?').join(',')})`,
    [eventId, ...statuses],
  );

export const waitingEventIds = (conn) =>
  query(
    conn,
    `SELECT DISTINCT w.event_id FROM waitlist_entries w
       JOIN capacity_counters cc ON cc.event_id = w.event_id
       JOIN events e ON e.id = w.event_id
      WHERE w.status = 'WAITING' AND cc.confirmed_count + cc.held_count < cc.capacity
        AND e.status IN ('PUBLISHED','CLOSED') AND e.starts_at > UTC_TIMESTAMP(3)`,
  );
