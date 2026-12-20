import { query, one } from './base.js';

export async function insertTicket(conn, { registrationId, tokenHash, tokenSalt }) {
  const res = await query(conn, 'INSERT INTO tickets (registration_id, token_hash, token_salt) VALUES (?, ?, ?)', [
    registrationId,
    tokenHash,
    tokenSalt,
  ]);
  return res.insertId;
}

export const findTicketByRegistration = (conn, registrationId, { forUpdate = false } = {}) =>
  one(
    conn,
    `SELECT id, registration_id, token_salt, status, issued_at, revoked_at FROM tickets
      WHERE registration_id = ?${forUpdate ? ' FOR UPDATE' : ''}`,
    [registrationId],
  );

export const findTicketByHash = (conn, tokenHash) =>
  one(
    conn,
    `SELECT t.id, t.registration_id, t.status, r.event_id, r.user_id
       FROM tickets t JOIN registrations r ON r.id = t.registration_id
      WHERE t.token_hash = ?`,
    [tokenHash],
  );

export async function setTicketStatus(conn, id, from, to) {
  const res = await query(
    conn,
    `UPDATE tickets SET status = ?${to === 'REVOKED' ? ', revoked_at = UTC_TIMESTAMP(3)' : ''} WHERE id = ? AND status = ?`,
    [to, id, from],
  );
  return res.affectedRows === 1;
}

export const revokeTicketsForEvent = (conn, eventId) =>
  query(
    conn,
    `UPDATE tickets t JOIN registrations r ON r.id = t.registration_id
        SET t.status = 'REVOKED', t.revoked_at = UTC_TIMESTAMP(3)
      WHERE r.event_id = ? AND t.status = 'ACTIVE'`,
    [eventId],
  );

// ----- check-ins -----
export const findCheckinByRegistration = (conn, registrationId) =>
  one(conn, 'SELECT id, registration_id, ticket_id, checked_in_at, staff_id, method FROM checkins WHERE registration_id = ?', [registrationId]);

export async function insertCheckin(conn, { registrationId, ticketId, staffId, method, exceptionReason }) {
  const res = await query(
    conn,
    'INSERT INTO checkins (registration_id, ticket_id, staff_id, method, exception_reason) VALUES (?, ?, ?, ?, ?)',
    [registrationId, ticketId, staffId, method, exceptionReason ?? null],
  );
  return res.insertId;
}

export const countCheckins = async (conn, eventId) =>
  (
    await one(
      conn,
      'SELECT COUNT(*) AS n FROM checkins c JOIN registrations r ON r.id = c.registration_id WHERE r.event_id = ?',
      [eventId],
    )
  ).n;

export const recentCheckins = (conn, eventId, limit = 15) =>
  query(
    conn,
    `SELECT c.id, c.registration_id, c.checked_in_at, c.method, u.display_name
       FROM checkins c JOIN registrations r ON r.id = c.registration_id JOIN users u ON u.id = r.user_id
      WHERE r.event_id = ? ORDER BY c.checked_in_at DESC, c.id DESC LIMIT ${Number(limit) | 0}`,
    [eventId],
  );
