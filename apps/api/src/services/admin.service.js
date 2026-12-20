import { pool, withTransaction } from '../config/db.js';
import * as users from '../repositories/user.repository.js';
import { revokeAllForUser } from '../repositories/session.repository.js';
import * as ops from '../repositories/ops.repository.js';
import { encodeCursor, decodeCursor } from '../repositories/base.js';
import { AppError, forbidden, notFound } from '../middleware/errors.js';
import { adminOrgIds } from './authz.service.js';

function requireAdmin(auth) {
  const orgIds = adminOrgIds(auth);
  if (!orgIds.length) throw forbidden('Administrator role required');
  return orgIds;
}

/** Users with their roles in the administrator's organizations. Password hashes are never selected. */
export async function listUsers(auth, { q, cursor, limit }) {
  const orgIds = requireAdmin(auth);
  const after = decodeCursor(cursor);
  const rows = await users.searchUsers(pool, { q, afterId: after?.i, limit });
  const items = rows.slice(0, limit);
  const memberships = await users.membershipsForUsers(pool, items.map((u) => u.id));
  return {
    items: items.map((u) => ({
      ...u,
      memberships: memberships.filter((m) => m.user_id === u.id && orgIds.includes(m.org_id)),
    })),
    next_cursor: rows.length > limit ? encodeCursor({ i: items[items.length - 1].id }) : null,
    organizations: await users.listOrganizations(pool, orgIds),
  };
}

export async function grantRole(auth, userId, { org_id: orgId, role }, requestId) {
  const orgIds = requireAdmin(auth);
  if (!orgIds.includes(orgId)) throw forbidden('You can only manage roles in your own organizations');
  const user = await users.findUserById(pool, userId);
  if (!user) throw notFound('User');
  return withTransaction(async (conn) => {
    const id = await users.insertMembership(conn, { orgId, userId, role });
    await ops.insertAudit(conn, {
      orgId,
      actorId: auth.userId,
      action: 'ROLE_GRANTED',
      resourceType: 'user',
      resourceId: String(userId),
      requestId,
      metadata: { role },
    });
    return users.findMembership(conn, id);
  });
}

export async function revokeRole(auth, membershipId, requestId) {
  const orgIds = requireAdmin(auth);
  const m = await users.findMembership(pool, membershipId);
  if (!m || !orgIds.includes(m.org_id)) throw notFound('Membership');
  if (m.user_id === auth.userId && m.role === 'ADMIN') throw new AppError(409, 'SELF_LOCKOUT', 'You cannot remove your own admin role');
  await withTransaction(async (conn) => {
    await users.deleteMembership(conn, membershipId);
    await ops.insertAudit(conn, {
      orgId: m.org_id,
      actorId: auth.userId,
      action: 'ROLE_REVOKED',
      resourceType: 'user',
      resourceId: String(m.user_id),
      requestId,
      metadata: { role: m.role },
    });
  });
}

export async function setUserStatus(auth, userId, status, requestId) {
  const orgIds = requireAdmin(auth);
  if (userId === auth.userId) throw new AppError(409, 'SELF_LOCKOUT', 'You cannot change your own status');
  const user = await users.findUserById(pool, userId);
  if (!user) throw notFound('User');
  await withTransaction(async (conn) => {
    await users.setUserStatus(conn, userId, status);
    if (status === 'DISABLED') await revokeAllForUser(conn, userId);
    await ops.insertAudit(conn, {
      orgId: orgIds[0],
      actorId: auth.userId,
      action: status === 'DISABLED' ? 'USER_DISABLED' : 'USER_ENABLED',
      resourceType: 'user',
      resourceId: String(userId),
      requestId,
    });
  });
  return users.findUserById(pool, userId);
}

export async function auditLog(auth, { org_id: orgId, action, cursor, limit }) {
  const orgIds = requireAdmin(auth);
  const scope = orgId ? (orgIds.includes(orgId) ? [orgId] : []) : orgIds;
  if (!scope.length) throw forbidden('You can only view audit logs of your own organizations');
  const before = decodeCursor(cursor);
  const rows = await ops.listAudit(pool, { orgIds: scope, action, beforeId: before?.i, limit });
  const items = rows.slice(0, limit);
  return { items, next_cursor: rows.length > limit ? encodeCursor({ i: items[items.length - 1].id }) : null };
}

export async function exceptions(auth) {
  const orgIds = requireAdmin(auth);
  return {
    manual_checkins: await ops.listManualCheckins(pool, orgIds),
    failed_reports: await ops.listFailedReports(pool, orgIds),
    pending_outbox: await ops.countPendingOutbox(pool),
  };
}
