import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { pool, withTransaction } from '../config/db.js';
import { findUserByEmail, insertUser } from '../repositories/user.repository.js';
import {
  insertRefreshSession,
  findRefreshSessionForUpdate,
  markRotated,
  revokeSession,
  revokeFamily,
} from '../repositories/session.repository.js';
import { insertAudit } from '../repositories/ops.repository.js';
import { AppError, conflict, unauthorized } from '../middleware/errors.js';
import { randomToken, sha256, signAccessToken } from './token.service.js';

// Used to equalize timing when the email does not exist.
const DUMMY_HASH = bcrypt.hashSync('timing-equalizer-not-a-password', 10);

const refreshExpiry = () => new Date(Date.now() + env.REFRESH_TOKEN_TTL_DAYS * 86400_000);

async function startSession(conn, userId, familyId = randomUUID()) {
  const refreshToken = randomToken(32);
  const sessionId = await insertRefreshSession(conn, {
    userId,
    familyId,
    tokenHash: sha256(refreshToken),
    expiresAt: refreshExpiry(),
  });
  return {
    sessionId,
    refreshToken,
    accessToken: signAccessToken({ userId, sessionId }),
    csrfToken: randomToken(24),
  };
}

export async function registerAccount({ email, password, display_name: displayName }, { requestId }) {
  const passwordHash = await bcrypt.hash(password, env.BCRYPT_COST);
  try {
    return await withTransaction(async (conn) => {
      const userId = await insertUser(conn, { email, passwordHash, displayName });
      const session = await startSession(conn, userId);
      await insertAudit(conn, { actorId: userId, action: 'USER_REGISTERED', resourceType: 'user', resourceId: String(userId), requestId });
      return { user: { id: userId, email, display_name: displayName }, ...session };
    });
  } catch (err) {
    if (err.code === 'ER_DUP_ENTRY') throw conflict('EMAIL_TAKEN', 'An account with this email already exists');
    throw err;
  }
}

export async function login({ email, password }, { requestId }) {
  const user = await findUserByEmail(pool, email);
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  if (user.status !== 'ACTIVE') throw new AppError(403, 'ACCOUNT_DISABLED', 'This account is disabled');
  return withTransaction(async (conn) => {
    const session = await startSession(conn, user.id);
    await insertAudit(conn, { actorId: user.id, action: 'USER_LOGIN', resourceType: 'user', resourceId: String(user.id), requestId });
    return { user: { id: user.id, email: user.email, display_name: user.display_name }, ...session };
  });
}

/**
 * Rotates a refresh session. Presenting an already-rotated or revoked token is treated as
 * theft: the entire session family is revoked.
 */
export async function refresh(refreshToken, { requestId }) {
  if (!refreshToken) throw unauthorized('Missing refresh session');
  const result = await withTransaction(async (conn) => {
    const current = await findRefreshSessionForUpdate(conn, sha256(refreshToken));
    if (!current) return { error: unauthorized('Unknown refresh session') };
    if (current.revoked_at) {
      await revokeFamily(conn, current.family_id);
      await insertAudit(conn, {
        actorId: current.user_id,
        action: 'REFRESH_TOKEN_REUSE_DETECTED',
        resourceType: 'session',
        resourceId: String(current.id),
        requestId,
      });
      return { error: new AppError(401, 'REFRESH_REUSED', 'Session revoked. Please sign in again.') };
    }
    if (new Date(current.expires_at) <= new Date()) return { error: unauthorized('Refresh session expired') };
    const next = await startSession(conn, current.user_id, current.family_id);
    await markRotated(conn, current.id, next.sessionId);
    return { userId: current.user_id, ...next };
  });
  // Commit the family revocation before surfacing the error.
  if (result.error) throw result.error;
  return result;
}

export async function logout(refreshToken, { requestId }) {
  if (!refreshToken) return;
  await withTransaction(async (conn) => {
    const current = await findRefreshSessionForUpdate(conn, sha256(refreshToken));
    if (!current) return;
    await revokeSession(conn, current.id);
    await insertAudit(conn, { actorId: current.user_id, action: 'USER_LOGOUT', resourceType: 'session', resourceId: String(current.id), requestId });
  });
}
