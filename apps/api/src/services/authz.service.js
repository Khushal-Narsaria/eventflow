import { ROLES } from '@eventflow/shared';
import { pool } from '../config/db.js';
import { findActiveUserWithSession, listMemberships } from '../repositories/user.repository.js';
import { isEventStaff } from '../repositories/event.repository.js';
import { notFound, forbidden } from '../middleware/errors.js';

/** Builds the request's auth context from the database (never from client input). */
export async function loadAuthContext(userId, sessionId) {
  const user = await findActiveUserWithSession(pool, userId, sessionId);
  if (!user) return null;
  const memberships = await listMemberships(pool, userId);
  return {
    userId: user.id,
    sessionId,
    email: user.email,
    displayName: user.display_name,
    memberships: memberships.map((m) => ({ id: m.id, orgId: m.org_id, orgName: m.org_name, role: m.role })),
  };
}

export const hasOrgRole = (auth, orgId, ...roles) =>
  Boolean(auth?.memberships.some((m) => m.orgId === orgId && roles.includes(m.role)));

export const adminOrgIds = (auth) => auth.memberships.filter((m) => m.role === ROLES.ADMIN).map((m) => m.orgId);

/** Organizer who owns the event (and still belongs to its org), or an admin of that org. */
export const canManageEvent = (auth, event) =>
  Boolean(
    auth &&
      event &&
      ((event.owner_id === auth.userId && hasOrgRole(auth, event.org_id, ROLES.ORGANIZER)) ||
        hasOrgRole(auth, event.org_id, ROLES.ADMIN)),
  );

/** Check-in scope: staff assigned to this event (with STAFF role in its org), or its managers. */
export async function canStaffEvent(conn, auth, event) {
  if (canManageEvent(auth, event)) return true;
  if (!hasOrgRole(auth, event.org_id, ROLES.STAFF)) return false;
  return isEventStaff(conn, event.id, auth.userId);
}

/**
 * Object-level guard. Callers who cannot see the event at all get 404 (no existence leak);
 * callers who can see it but lack rights get 403.
 */
export function assertCanManage(auth, event, { visible = false } = {}) {
  if (!event) throw notFound('Event');
  if (!canManageEvent(auth, event)) throw visible ? forbidden() : notFound('Event');
}
