import { EVENT_STATUS as ES, EVENT_TRANSITIONS, OUTBOX_TYPES, ROLES, canTransition, decodeId } from '@eventflow/shared';
import { pool, withTransaction } from '../config/db.js';
import * as events from '../repositories/event.repository.js';
import { lockCounter, setCounterCapacity, listUsersForEvent } from '../repositories/registration.repository.js';
import { revokeTicketsForEvent } from '../repositories/ticket.repository.js';
import { enqueueOutbox, insertAudit } from '../repositories/ops.repository.js';
import { findUserByEmail } from '../repositories/user.repository.js';
import { query, encodeCursor, decodeCursor } from '../repositories/base.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../middleware/errors.js';
import { scheduleRefinement } from '../validation/schemas.js';
import { hasOrgRole, assertCanManage, canManageEvent } from './authz.service.js';
import { evaluateEligibility } from './eligibility.js';
import { getCatalogPage, invalidateCatalog } from './cache.service.js';

// Fields an organizer may still change once registration is live.
const EDITABLE_AFTER_PUBLISH = new Set([
  'title',
  'description',
  'location',
  'capacity',
  'registration_close_at',
  'cancellation_cutoff_hours',
]);

const audit = (conn, auth, event, action, requestId, metadata) =>
  insertAudit(conn, {
    orgId: event.org_id,
    actorId: auth.userId,
    action,
    resourceType: 'event',
    resourceId: String(event.id),
    requestId,
    metadata,
  });

export async function listPublicEvents(filters, auth) {
  const after = filters.cursor ? decodeCursor(filters.cursor) : null;
  const page = await getCatalogPage({ ...filters, cursor: filters.cursor || null }, async () => {
    const rows = await events.listPublishedEvents(pool, { ...filters, after });
    const hasMore = rows.length > filters.limit;
    const items = rows.slice(0, filters.limit);
    const last = items[items.length - 1];
    return {
      items,
      next_cursor: hasMore && last ? encodeCursor({ s: new Date(last.starts_at).toISOString(), i: last.id }) : null,
    };
  });
  // Eligibility is per user, so it is computed after the shared cache.
  const user = auth ? { email: auth.email, status: 'ACTIVE' } : null;
  return {
    ...page,
    items: page.items.map((e) => ({ ...e, eligibility: evaluateEligibility(e, user) })),
  };
}

export async function getEvent(eventId, auth) {
  const event = await events.findEventWithAvailability(pool, eventId);
  if (!event) throw notFound('Event');
  const manager = canManageEvent(auth, event);
  if (event.status === ES.DRAFT && !manager) throw notFound('Event');
  const sessions = await events.listSessions(pool, eventId);
  const staff = manager ? await events.listStaff(pool, eventId) : undefined;
  const user = auth ? { email: auth.email, status: 'ACTIVE' } : null;
  return { event, sessions, staff, manager, eligibility: evaluateEligibility(event, user) };
}

export async function createEvent(auth, body, requestId) {
  if (!hasOrgRole(auth, body.org_id, ROLES.ORGANIZER)) throw forbidden('You must be an organizer of this organization');
  return withTransaction(async (conn) => {
    const id = await events.insertEvent(conn, { ...body, owner_id: auth.userId });
    const event = await events.findEventById(conn, id);
    await audit(conn, auth, event, 'EVENT_CREATED', requestId, { title: event.title });
    return event;
  });
}

export async function updateEvent(auth, eventId, body, requestId) {
  const { version, ...changes } = body;
  const result = await withTransaction(async (conn) => {
    const counter = await lockCounter(conn, eventId); // capacity changes share the registration lock
    const event = await events.findEventById(conn, eventId, { forUpdate: true });
    assertCanManage(auth, event);
    if (!counter) throw notFound('Event');
    if (event.version !== version)
      throw conflict('VERSION_CONFLICT', 'The event was changed by someone else. Reload and try again.', { current_version: event.version });
    if ([ES.CANCELLED, ES.ARCHIVED, ES.COMPLETED].includes(event.status))
      throw conflict('EVENT_LOCKED', `A ${event.status} event cannot be edited`);
    if (event.status !== ES.DRAFT) {
      const blocked = Object.keys(changes).filter((k) => !EDITABLE_AFTER_PUBLISH.has(k));
      if (blocked.length) throw conflict('FIELD_LOCKED', `These fields cannot change after publishing: ${blocked.join(', ')}`);
    }
    const merged = { ...event, ...changes };
    const issues = [];
    scheduleRefinement(merged, { addIssue: (i) => issues.push({ path: i.path.join('.'), message: i.message }) });
    if (issues.length) throw unprocessable('VALIDATION_FAILED', 'Invalid schedule', issues);

    let capacityIncreased = false;
    if (changes.capacity !== undefined && changes.capacity !== counter.capacity) {
      const committed = counter.confirmed_count + counter.held_count;
      if (changes.capacity < committed)
        throw conflict('CAPACITY_BELOW_COMMITTED', `Capacity cannot be below the ${committed} confirmed or held seats`);
      capacityIncreased = changes.capacity > counter.capacity;
      await setCounterCapacity(conn, eventId, changes.capacity);
    }
    const ok = await events.updateEventVersioned(conn, eventId, version, changes);
    if (!ok) throw conflict('VERSION_CONFLICT', 'The event was changed by someone else. Reload and try again.');
    if (capacityIncreased) await enqueueOutbox(conn, OUTBOX_TYPES.WAITLIST_PROMOTE, { event_id: eventId });
    await audit(conn, auth, event, 'EVENT_UPDATED', requestId, { fields: Object.keys(changes) });
    return events.findEventById(conn, eventId);
  });
  await invalidateCatalog();
  return result;
}

function assertEventTransition(event, to) {
  if (!canTransition(EVENT_TRANSITIONS, event.status, to))
    throw conflict('INVALID_TRANSITION', `Event cannot move from ${event.status} to ${to}`);
}

/** Validates schedule rules, then DRAFT -> PUBLISHED. */
export async function publishEvent(auth, eventId, version, requestId) {
  const result = await withTransaction(async (conn) => {
    const event = await events.findEventById(conn, eventId, { forUpdate: true });
    assertCanManage(auth, event);
    assertEventTransition(event, ES.PUBLISHED);
    if (event.version !== version) throw conflict('VERSION_CONFLICT', 'The event was changed by someone else. Reload and try again.');
    const now = new Date();
    const problems = [];
    if (new Date(event.starts_at) <= now) problems.push('Event start must be in the future');
    if (new Date(event.registration_close_at) <= now) problems.push('Registration close must be in the future');
    if (new Date(event.registration_close_at) > new Date(event.starts_at)) problems.push('Registration must close by the event start');
    if (problems.length) throw unprocessable('SCHEDULE_INVALID', 'Event cannot be published', problems);
    await events.updateEventVersioned(conn, eventId, version, { status: ES.PUBLISHED });
    await enqueueOutbox(conn, OUTBOX_TYPES.EVENT_PUBLISHED, { event_id: eventId, owner_id: event.owner_id });
    await audit(conn, auth, event, 'EVENT_PUBLISHED', requestId);
    return events.findEventById(conn, eventId);
  });
  await invalidateCatalog();
  return result;
}

/** CLOSED / COMPLETED / ARCHIVED transitions with the version check. */
export async function transitionEvent(auth, eventId, to, version, requestId) {
  const result = await withTransaction(async (conn) => {
    const event = await events.findEventById(conn, eventId, { forUpdate: true });
    assertCanManage(auth, event);
    assertEventTransition(event, to);
    if (event.version !== version) throw conflict('VERSION_CONFLICT', 'The event was changed by someone else. Reload and try again.');
    if (to === ES.COMPLETED && new Date(event.starts_at) > new Date())
      throw conflict('EVENT_NOT_STARTED', 'An event can only be completed after it starts');
    await events.updateEventVersioned(conn, eventId, version, { status: to });
    await audit(conn, auth, event, `EVENT_${to}`, requestId);
    return events.findEventById(conn, eventId);
  });
  await invalidateCatalog();
  return result;
}

/** PUBLISHED/CLOSED -> CANCELLED with a reason; revokes tickets and notifies registrants. */
export async function cancelEvent(auth, eventId, { version, reason }, requestId) {
  const result = await withTransaction(async (conn) => {
    await lockCounter(conn, eventId);
    const event = await events.findEventById(conn, eventId, { forUpdate: true });
    assertCanManage(auth, event);
    assertEventTransition(event, ES.CANCELLED);
    if (event.version !== version) throw conflict('VERSION_CONFLICT', 'The event was changed by someone else. Reload and try again.');
    await events.updateEventVersioned(conn, eventId, version, { status: ES.CANCELLED, cancel_reason: reason });
    await revokeTicketsForEvent(conn, eventId);
    await query(conn, "UPDATE waitlist_entries SET status = 'CANCELLED' WHERE event_id = ? AND status IN ('WAITING','OFFERED')", [eventId]);
    const affected = await listUsersForEvent(conn, eventId, ['CONFIRMED', 'WAITLISTED', 'OFFERED']);
    await enqueueOutbox(conn, OUTBOX_TYPES.EVENT_CANCELLED, {
      event_id: eventId,
      owner_id: event.owner_id,
      user_ids: affected.map((a) => a.user_id),
    });
    await audit(conn, auth, event, 'EVENT_CANCELLED', requestId, { affected_registrations: affected.length });
    return events.findEventById(conn, eventId);
  });
  await invalidateCatalog();
  return result;
}

export const listManagedEvents = (auth) => events.listManagedEvents(pool, auth.userId);
export const listStaffedEvents = (auth) => events.listStaffedEvents(pool, auth.userId);

async function loadManaged(auth, eventId) {
  const event = await events.findEventById(pool, eventId);
  assertCanManage(auth, event);
  return event;
}

export async function addSession(auth, eventId, body, requestId) {
  const event = await loadManaged(auth, eventId);
  if ([ES.CANCELLED, ES.ARCHIVED, ES.COMPLETED].includes(event.status)) throw conflict('EVENT_LOCKED', 'Event can no longer be edited');
  if (new Date(body.starts_at) < new Date(event.starts_at) || new Date(body.ends_at) > new Date(event.ends_at))
    throw unprocessable('SESSION_OUTSIDE_EVENT', 'Sessions must fall within the event schedule');
  if (body.capacity && body.capacity > event.capacity)
    throw unprocessable('SESSION_CAPACITY', 'Session capacity cannot exceed event capacity');
  return withTransaction(async (conn) => {
    const id = await events.insertSession(conn, eventId, body);
    await audit(conn, auth, event, 'SESSION_CREATED', requestId, { session_id: id });
    return (await events.listSessions(conn, eventId)).find((s) => s.id === id);
  });
}

export async function removeSession(auth, eventId, sessionId, requestId) {
  const event = await loadManaged(auth, eventId);
  await withTransaction(async (conn) => {
    const res = await events.deleteSession(conn, eventId, sessionId);
    if (!res.affectedRows) throw notFound('Session');
    await audit(conn, auth, event, 'SESSION_DELETED', requestId, { session_id: sessionId });
  });
}

/** Assign check-in staff. The user must hold the STAFF role in the event's organization. */
export async function assignStaff(auth, eventId, email, requestId) {
  const event = await loadManaged(auth, eventId);
  const user = await findUserByEmail(pool, email);
  const isStaff = user && (await query(pool, "SELECT 1 FROM memberships WHERE user_id = ? AND org_id = ? AND role = 'STAFF'", [user.id, event.org_id])).length;
  if (!isStaff) throw new AppError(422, 'NOT_ORG_STAFF', 'That user is not a staff member of this organization');
  await withTransaction(async (conn) => {
    await events.insertStaff(conn, eventId, user.id);
    await audit(conn, auth, event, 'STAFF_ASSIGNED', requestId, { user_id: user.id });
  });
  return events.listStaff(pool, eventId);
}

export async function unassignStaff(auth, eventId, userId, requestId) {
  const event = await loadManaged(auth, eventId);
  await withTransaction(async (conn) => {
    await events.deleteStaff(conn, eventId, userId);
    await audit(conn, auth, event, 'STAFF_UNASSIGNED', requestId, { user_id: userId });
  });
  return events.listStaff(pool, eventId);
}

export { loadManaged };
export const decodeEventId = (v) => decodeId('event', v);
