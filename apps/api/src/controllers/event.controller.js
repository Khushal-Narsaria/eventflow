import { EVENT_STATUS, encodeId } from '@eventflow/shared';
import { pool } from '../config/db.js';
import * as eventService from '../services/event.service.js';
import * as registrationService from '../services/registration.service.js';
import * as checkinService from '../services/checkin.service.js';
import * as analyticsService from '../services/analytics.service.js';
import { listRegistrationsForEvent } from '../repositories/registration.repository.js';
import { encodeCursor, decodeCursor } from '../repositories/base.js';
import { idempotencyKeyHeader } from '../validation/schemas.js';
import { unprocessable } from '../middleware/errors.js';
import {
  serializeEvent,
  serializeSession,
  serializeStaff,
  serializeRegistration,
  serializeEventRegistration,
  serializeCheckin,
} from './serializers.js';

export async function list(req, res) {
  const page = await eventService.listPublicEvents(req.validatedQuery, req.auth);
  res.set('X-Cache', page.cache);
  res.json({ items: page.items.map((e) => serializeEvent(e)), next_cursor: page.next_cursor });
}

export async function get(req, res) {
  const { event, sessions, staff, manager, eligibility } = await eventService.getEvent(req.params.id, req.auth);
  res.json({
    ...serializeEvent(event),
    eligibility,
    can_manage: manager,
    sessions: sessions.map(serializeSession),
    staff: staff?.map(serializeStaff),
  });
}

export async function create(req, res) {
  const event = await eventService.createEvent(req.auth, req.body, req.id);
  res.status(201).location(`/events/${encodeId('event', event.id)}`).json(serializeEvent(event));
}

export async function update(req, res) {
  res.json(serializeEvent(await eventService.updateEvent(req.auth, req.params.id, req.body, req.id)));
}

export async function publish(req, res) {
  res.json(serializeEvent(await eventService.publishEvent(req.auth, req.params.id, req.body.version, req.id)));
}

export const transition = (to) => async (req, res) => {
  res.json(serializeEvent(await eventService.transitionEvent(req.auth, req.params.id, to, req.body.version, req.id)));
};
export const close = transition(EVENT_STATUS.CLOSED);
export const complete = transition(EVENT_STATUS.COMPLETED);
export const archive = transition(EVENT_STATUS.ARCHIVED);

export async function cancel(req, res) {
  res.json(serializeEvent(await eventService.cancelEvent(req.auth, req.params.id, req.body, req.id)));
}

export async function managed(req, res) {
  res.json({ items: (await eventService.listManagedEvents(req.auth)).map((e) => serializeEvent(e)) });
}

export async function staffed(req, res) {
  res.json({ items: (await eventService.listStaffedEvents(req.auth)).map((e) => serializeEvent(e)) });
}

export async function register(req, res) {
  const rawKey = req.get('idempotency-key');
  let idempotencyKey;
  if (rawKey !== undefined) {
    const parsed = idempotencyKeyHeader.safeParse(rawKey);
    if (!parsed.success) throw unprocessable('INVALID_IDEMPOTENCY_KEY', 'Idempotency-Key must be 8-100 URL-safe characters');
    idempotencyKey = parsed.data;
  }
  const result = await registrationService.registerForEvent({
    auth: req.auth,
    eventId: req.params.id,
    idempotencyKey,
    body: req.body,
    requestId: req.id,
  });
  if (result.replayed) res.set('Idempotent-Replayed', 'true');
  res.status(result.httpStatus).json(serializeRegistration(result.registration));
}

export async function registrations(req, res) {
  await eventService.loadManaged(req.auth, req.params.id);
  const { status, q, cursor, limit } = req.validatedQuery;
  const after = decodeCursor(cursor);
  const rows = await listRegistrationsForEvent(pool, req.params.id, { status, q, afterId: after?.i, limit });
  const items = rows.slice(0, limit);
  res.json({
    items: items.map(serializeEventRegistration),
    next_cursor: rows.length > limit ? encodeCursor({ i: items[items.length - 1].id }) : null,
  });
}

export async function checkin(req, res) {
  const r = await checkinService.checkIn({ auth: req.auth, eventId: req.params.id, body: req.body, requestId: req.id });
  res.status(r.httpStatus).json({ ...serializeCheckin(r.checkin), status: r.result });
}

export async function checkinQueue(req, res) {
  const q = await checkinService.checkinQueue({ auth: req.auth, eventId: req.params.id, q: req.validatedQuery.q });
  res.json({
    event: { id: encodeId('event', q.event.id), title: q.event.title, status: q.event.status, timezone: q.event.timezone, starts_at: q.event.starts_at },
    capacity: q.counter.capacity,
    confirmed: q.counter.confirmed_count,
    checked_in: Number(q.checkedIn),
    recent: q.recent.map((c) => ({ ...serializeCheckin(c), display_name: c.display_name })),
    matches: q.matches.map((m) => ({ registration_id: encodeId('registration', m.registration_id), display_name: m.display_name, status: m.status })),
  });
}

export async function analytics(req, res) {
  res.json(await analyticsService.eventAnalytics(req.auth, req.params.id));
}

export async function forecast(req, res) {
  res.json(await analyticsService.eventForecast(req.auth, req.params.id));
}

export async function addSession(req, res) {
  res.status(201).json(serializeSession(await eventService.addSession(req.auth, req.params.id, req.body, req.id)));
}

export async function removeSession(req, res) {
  await eventService.removeSession(req.auth, req.params.id, req.params.sessionId, req.id);
  res.status(204).end();
}

export async function assignStaff(req, res) {
  res.status(201).json({ items: (await eventService.assignStaff(req.auth, req.params.id, req.body.email, req.id)).map(serializeStaff) });
}

export async function unassignStaff(req, res) {
  res.json({ items: (await eventService.unassignStaff(req.auth, req.params.id, req.params.userId, req.id)).map(serializeStaff) });
}
