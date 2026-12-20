import { query, one, likeTerm, limitSql } from './base.js';

const EVENT_COLUMNS = `e.id, e.org_id, e.owner_id, e.title, e.description, e.category, e.location, e.location_type,
  e.timezone, e.status, e.starts_at, e.ends_at, e.registration_open_at, e.registration_close_at, e.capacity,
  e.cancellation_cutoff_hours, e.eligible_email_domain, e.cancel_reason, e.version, e.created_at, e.updated_at`;

const AVAILABILITY_COLUMNS = `cc.confirmed_count, cc.held_count,
  (SELECT COUNT(*) FROM waitlist_entries w WHERE w.event_id = e.id AND w.status = 'WAITING') AS waitlist_count`;

export const findEventById = (conn, id, { forUpdate = false } = {}) =>
  one(
    conn,
    `SELECT ${EVENT_COLUMNS}, o.name AS org_name FROM events e JOIN organizations o ON o.id = e.org_id
      WHERE e.id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
    [id],
  );

export const findEventWithAvailability = (conn, id) =>
  one(
    conn,
    `SELECT ${EVENT_COLUMNS}, o.name AS org_name, ${AVAILABILITY_COLUMNS}
       FROM events e JOIN organizations o ON o.id = e.org_id
       JOIN capacity_counters cc ON cc.event_id = e.id
      WHERE e.id = ?`,
    [id],
  );

export async function insertEvent(conn, e) {
  const res = await query(
    conn,
    `INSERT INTO events (org_id, owner_id, title, description, category, location, location_type, timezone,
       starts_at, ends_at, registration_open_at, registration_close_at, capacity, cancellation_cutoff_hours,
       eligible_email_domain)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.org_id,
      e.owner_id,
      e.title,
      e.description ?? null,
      e.category,
      e.location ?? null,
      e.location_type,
      e.timezone,
      e.starts_at,
      e.ends_at,
      e.registration_open_at,
      e.registration_close_at,
      e.capacity,
      e.cancellation_cutoff_hours,
      e.eligible_email_domain ?? null,
    ],
  );
  await query(conn, 'INSERT INTO capacity_counters (event_id, capacity) VALUES (?, ?)', [res.insertId, e.capacity]);
  return res.insertId;
}

const UPDATABLE = new Set([
  'title',
  'description',
  'category',
  'location',
  'location_type',
  'timezone',
  'starts_at',
  'ends_at',
  'registration_open_at',
  'registration_close_at',
  'capacity',
  'cancellation_cutoff_hours',
  'eligible_email_domain',
  'status',
  'cancel_reason',
]);

/** Optimistic concurrency: the update only applies when the stored version matches. */
export async function updateEventVersioned(conn, id, expectedVersion, fields) {
  const keys = Object.keys(fields).filter((k) => UPDATABLE.has(k));
  const sets = keys.map((k) => `${k} = ?`);
  sets.push('version = version + 1');
  const res = await query(conn, `UPDATE events SET ${sets.join(', ')} WHERE id = ? AND version = ?`, [
    ...keys.map((k) => fields[k] ?? null),
    id,
    expectedVersion,
  ]);
  return res.affectedRows === 1;
}

export async function listPublishedEvents(conn, { q, category, from, to, after, limit }) {
  const where = ["e.status = 'PUBLISHED'"];
  const params = [];
  if (q) {
    where.push('(e.title LIKE ? OR e.location LIKE ?)');
    params.push(likeTerm(q), likeTerm(q));
  }
  if (category) {
    where.push('e.category = ?');
    params.push(category);
  }
  if (from) {
    where.push('e.starts_at >= ?');
    params.push(from);
  }
  if (to) {
    where.push('e.starts_at <= ?');
    params.push(to);
  }
  if (after) {
    where.push('(e.starts_at > ? OR (e.starts_at = ? AND e.id > ?))');
    params.push(new Date(after.s), new Date(after.s), after.i);
  }
  return query(
    conn,
    `SELECT ${EVENT_COLUMNS}, o.name AS org_name, ${AVAILABILITY_COLUMNS}
       FROM events e JOIN organizations o ON o.id = e.org_id
       JOIN capacity_counters cc ON cc.event_id = e.id
      WHERE ${where.join(' AND ')}
      ORDER BY e.starts_at, e.id
      LIMIT ${limitSql(limit + 1)}`,
    params,
  );
}

/** Events the caller can manage: owner organizer, or org admin. */
export const listManagedEvents = (conn, userId) =>
  query(
    conn,
    `SELECT ${EVENT_COLUMNS}, o.name AS org_name, ${AVAILABILITY_COLUMNS},
            (SELECT COUNT(*) FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = e.id) AS checked_in_count,
            (SELECT COUNT(*) FROM waitlist_entries w WHERE w.event_id = e.id AND w.status = 'OFFERED') AS pending_offers
       FROM events e JOIN organizations o ON o.id = e.org_id
       JOIN capacity_counters cc ON cc.event_id = e.id
      WHERE (e.owner_id = ? AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ? AND m.org_id = e.org_id AND m.role = 'ORGANIZER'))
         OR EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = ? AND m.org_id = e.org_id AND m.role = 'ADMIN')
      ORDER BY e.starts_at DESC, e.id DESC`,
    [userId, userId, userId],
  );

export const listStaffedEvents = (conn, userId) =>
  query(
    conn,
    `SELECT ${EVENT_COLUMNS}, o.name AS org_name, cc.confirmed_count, cc.held_count,
            (SELECT COUNT(*) FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = e.id) AS checked_in_count
       FROM event_staff s JOIN events e ON e.id = s.event_id
       JOIN organizations o ON o.id = e.org_id
       JOIN capacity_counters cc ON cc.event_id = e.id
      WHERE s.user_id = ? AND e.status IN ('PUBLISHED','CLOSED')
      ORDER BY e.starts_at`,
    [userId],
  );

export const isEventStaff = async (conn, eventId, userId) =>
  Boolean(await one(conn, 'SELECT 1 AS ok FROM event_staff WHERE event_id = ? AND user_id = ?', [eventId, userId]));

// ----- sessions -----
export const listSessions = (conn, eventId) =>
  query(conn, 'SELECT id, event_id, title, starts_at, ends_at, location, capacity FROM sessions WHERE event_id = ? ORDER BY starts_at, id', [eventId]);

export async function insertSession(conn, eventId, s) {
  const res = await query(conn, 'INSERT INTO sessions (event_id, title, starts_at, ends_at, location, capacity) VALUES (?, ?, ?, ?, ?, ?)', [
    eventId,
    s.title,
    s.starts_at,
    s.ends_at,
    s.location ?? null,
    s.capacity ?? null,
  ]);
  return res.insertId;
}

export const deleteSession = (conn, eventId, sessionId) =>
  query(conn, 'DELETE FROM sessions WHERE id = ? AND event_id = ?', [sessionId, eventId]);

// ----- staff assignments -----
export const listStaff = (conn, eventId) =>
  query(
    conn,
    `SELECT u.id, u.display_name, u.email, s.created_at FROM event_staff s JOIN users u ON u.id = s.user_id
      WHERE s.event_id = ? ORDER BY u.display_name`,
    [eventId],
  );

export const insertStaff = (conn, eventId, userId) =>
  query(conn, 'INSERT IGNORE INTO event_staff (event_id, user_id) VALUES (?, ?)', [eventId, userId]);

export const deleteStaff = (conn, eventId, userId) =>
  query(conn, 'DELETE FROM event_staff WHERE event_id = ? AND user_id = ?', [eventId, userId]);
