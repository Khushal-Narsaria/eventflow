import { query, one } from './base.js';

export async function insertRefreshSession(conn, { userId, familyId, tokenHash, expiresAt }) {
  const res = await query(
    conn,
    'INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at) VALUES (?, ?, ?, ?)',
    [userId, familyId, tokenHash, expiresAt],
  );
  return res.insertId;
}

export const findRefreshSessionForUpdate = (conn, tokenHash) =>
  one(
    conn,
    'SELECT id, user_id, family_id, expires_at, revoked_at, replaced_by FROM refresh_sessions WHERE token_hash = ? FOR UPDATE',
    [tokenHash],
  );

export const markRotated = (conn, id, replacedBy) =>
  query(conn, 'UPDATE refresh_sessions SET revoked_at = UTC_TIMESTAMP(3), replaced_by = ? WHERE id = ?', [replacedBy, id]);

export const revokeSession = (conn, id) =>
  query(conn, 'UPDATE refresh_sessions SET revoked_at = UTC_TIMESTAMP(3), replaced_by = NULL WHERE id = ?', [id]);

/** Reuse detection: revoke every session in the family. */
export const revokeFamily = (conn, familyId) =>
  query(
    conn,
    'UPDATE refresh_sessions SET revoked_at = COALESCE(revoked_at, UTC_TIMESTAMP(3)), replaced_by = NULL WHERE family_id = ?',
    [familyId],
  );

export const revokeAllForUser = (conn, userId) =>
  query(conn, 'UPDATE refresh_sessions SET revoked_at = UTC_TIMESTAMP(3), replaced_by = NULL WHERE user_id = ? AND revoked_at IS NULL', [userId]);
