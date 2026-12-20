import { query, one, likeTerm, limitSql } from './base.js';

export const findUserByEmail = (conn, email) =>
  one(conn, 'SELECT id, email, password_hash, display_name, status, created_at FROM users WHERE email = ?', [email]);

export const findUserById = (conn, id) =>
  one(conn, 'SELECT id, email, display_name, status, created_at FROM users WHERE id = ?', [id]);

export async function insertUser(conn, { email, passwordHash, displayName }) {
  const res = await query(conn, 'INSERT INTO users (email, password_hash, display_name) VALUES (?, ?, ?)', [
    email,
    passwordHash,
    displayName,
  ]);
  return res.insertId;
}

export const listMemberships = (conn, userId) =>
  query(
    conn,
    `SELECT m.id, m.org_id, m.role, o.name AS org_name
       FROM memberships m JOIN organizations o ON o.id = m.org_id
      WHERE m.user_id = ? ORDER BY m.org_id, m.role`,
    [userId],
  );

/** Active user + live (non-revoked, unexpired) refresh session family check for the access token. */
export const findActiveUserWithSession = (conn, userId, sessionId) =>
  one(
    conn,
    `SELECT u.id, u.email, u.display_name, u.status
       FROM users u
       JOIN refresh_sessions s ON s.user_id = u.id
      WHERE u.id = ? AND s.id = ? AND u.status = 'ACTIVE'
        AND s.expires_at > UTC_TIMESTAMP(3)
        AND (s.revoked_at IS NULL OR s.replaced_by IS NOT NULL)`,
    [userId, sessionId],
  );

export async function searchUsers(conn, { q, afterId, limit }) {
  const params = [];
  let where = 'WHERE 1=1';
  if (q) {
    where += ' AND (u.email LIKE ? OR u.display_name LIKE ?)';
    params.push(likeTerm(q), likeTerm(q));
  }
  if (afterId) {
    where += ' AND u.id > ?';
    params.push(afterId);
  }
  return query(
    conn,
    `SELECT u.id, u.email, u.display_name, u.status, u.created_at FROM users u ${where}
      ORDER BY u.id LIMIT ${limitSql(limit + 1)}`,
    params,
  );
}

export const membershipsForUsers = (conn, userIds) =>
  userIds.length
    ? query(
        conn,
        `SELECT m.id, m.user_id, m.org_id, m.role, o.name AS org_name FROM memberships m
           JOIN organizations o ON o.id = m.org_id WHERE m.user_id IN (${userIds.map(() => '?').join(',')})`,
        userIds,
      )
    : [];

export const findMembership = (conn, id) =>
  one(conn, 'SELECT id, org_id, user_id, role FROM memberships WHERE id = ?', [id]);

export async function insertMembership(conn, { orgId, userId, role }) {
  const res = await query(
    conn,
    'INSERT INTO memberships (org_id, user_id, role) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id)',
    [orgId, userId, role],
  );
  return res.insertId;
}

export const deleteMembership = (conn, id) => query(conn, 'DELETE FROM memberships WHERE id = ?', [id]);

export const setUserStatus = (conn, id, status) => query(conn, 'UPDATE users SET status = ? WHERE id = ?', [status, id]);

export const listOrganizations = (conn, ids) =>
  ids.length
    ? query(conn, `SELECT id, name FROM organizations WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY name`, ids)
    : [];
