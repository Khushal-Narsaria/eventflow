import { CHECKIN_RESULT, OUTBOX_TYPES, REGISTRATION_STATUS as RS, TICKET_STATUS } from '@eventflow/shared';
import { pool, withTransaction } from '../config/db.js';
import { findEventById } from '../repositories/event.repository.js';
import * as regs from '../repositories/registration.repository.js';
import * as tickets from '../repositories/ticket.repository.js';
import { enqueueOutbox, insertAudit } from '../repositories/ops.repository.js';
import { AppError, conflict, notFound } from '../middleware/errors.js';
import { query } from '../repositories/base.js';
import { canManageEvent, canStaffEvent } from './authz.service.js';
import { deriveTicketToken, hashTicketToken } from './token.service.js';
import { publishCheckin } from './realtime.service.js';

const CHECKIN_OPEN = new Set(['PUBLISHED', 'CLOSED']);

async function loadStaffScopedEvent(auth, eventId) {
  const event = await findEventById(pool, eventId);
  if (!event || !(await canStaffEvent(pool, auth, event))) throw notFound('Event');
  return event;
}

const invalid = () => new AppError(404, 'TICKET_INVALID', 'Ticket is not valid for this event');

/**
 * Validates a ticket and records exactly one check-in. A repeated scan of the same valid
 * ticket returns the existing check-in (HTTP 200, ALREADY_CHECKED_IN) without changing anything.
 * Manual exceptions (damaged QR etc.) require a reason and are written to the audit log.
 */
export async function checkIn({ auth, eventId, body, requestId }) {
  const event = await loadStaffScopedEvent(auth, eventId);
  if (!CHECKIN_OPEN.has(event.status)) throw conflict('CHECKIN_NOT_OPEN', `Check-in is not available for a ${event.status} event`);

  let registrationId;
  let ticketId;
  const manual = !body.ticket_token;
  if (!manual) {
    const ticket = await tickets.findTicketByHash(pool, hashTicketToken(body.ticket_token));
    if (!ticket || ticket.event_id !== eventId) throw invalid(); // forged token or wrong event
    registrationId = ticket.registration_id;
    ticketId = ticket.id;
  } else {
    registrationId = body.registration_id;
  }

  const result = await withTransaction(async (conn) => {
    const reg = await regs.findRegistration(conn, registrationId, { forUpdate: true });
    if (!reg || reg.event_id !== eventId) throw invalid();
    const existing = await tickets.findCheckinByRegistration(conn, reg.id);
    if (existing) return { httpStatus: 200, result: CHECKIN_RESULT.ALREADY_CHECKED_IN, checkin: existing };

    const ticket = await tickets.findTicketByRegistration(conn, reg.id, { forUpdate: true });
    if (!ticket || (ticketId && ticket.id !== ticketId)) throw invalid();
    if (ticket.status === TICKET_STATUS.REVOKED || reg.status !== RS.CONFIRMED)
      throw new AppError(409, 'TICKET_REVOKED', 'This ticket is no longer active (registration cancelled)');

    const checkinId = await tickets.insertCheckin(conn, {
      registrationId: reg.id,
      ticketId: ticket.id,
      staffId: auth.userId,
      method: manual ? 'MANUAL' : 'QR',
      exceptionReason: manual ? body.exception_reason : null,
    });
    await tickets.setTicketStatus(conn, ticket.id, TICKET_STATUS.ACTIVE, TICKET_STATUS.USED);
    const moved = await regs.transitionRegistration(conn, reg.id, RS.CONFIRMED, RS.CHECKED_IN);
    if (!moved) throw conflict('STATE_CONFLICT', 'Registration changed concurrently; retry');
    await regs.insertHistory(conn, {
      registrationId: reg.id,
      oldStatus: RS.CONFIRMED,
      newStatus: RS.CHECKED_IN,
      actorId: auth.userId,
      reason: manual ? 'manual exception' : 'qr scan',
    });
    await enqueueOutbox(conn, OUTBOX_TYPES.CHECKIN_RECORDED, { event_id: eventId, registration_id: reg.id, checkin_id: checkinId });
    if (manual)
      await insertAudit(conn, {
        orgId: event.org_id,
        actorId: auth.userId,
        action: 'CHECKIN_MANUAL_EXCEPTION',
        resourceType: 'registration',
        resourceId: String(reg.id),
        requestId,
        metadata: { event_id: eventId, reason_text: body.exception_reason },
      });
    const checkin = await tickets.findCheckinByRegistration(conn, reg.id);
    return { httpStatus: 201, result: CHECKIN_RESULT.CHECKED_IN, checkin };
  });

  if (result.httpStatus === 201) {
    const count = await tickets.countCheckins(pool, eventId);
    publishCheckin(eventId, { checked_in_count: count, checked_in_at: result.checkin.checked_in_at, method: result.checkin.method });
  }
  return result;
}

/** Check-in queue for staff: counts, recent check-ins and (optional) minimal attendee lookup. */
export async function checkinQueue({ auth, eventId, q }) {
  const event = await loadStaffScopedEvent(auth, eventId);
  const [counter] = await query(pool, 'SELECT capacity, confirmed_count, held_count FROM capacity_counters WHERE event_id = ?', [eventId]);
  const checkedIn = await tickets.countCheckins(pool, eventId);
  const recent = await tickets.recentCheckins(pool, eventId);
  let matches = [];
  if (q && q.length >= 2) {
    // Minimal participant details only: name, registration id and status.
    matches = await query(
      pool,
      `SELECT r.id AS registration_id, u.display_name, r.status FROM registrations r JOIN users u ON u.id = r.user_id
        WHERE r.event_id = ? AND r.status IN ('CONFIRMED','CHECKED_IN') AND (u.display_name LIKE ? OR u.email = ?)
        ORDER BY u.display_name LIMIT 10`,
      [eventId, `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`, q.toLowerCase()],
    );
  }
  return { event, counter, checkedIn, recent, matches };
}

/** Ticket view: the owner gets the credential; managers/staff get metadata only. */
export async function getTicket({ auth, registrationId }) {
  const reg = await regs.findRegistration(pool, registrationId);
  if (!reg) throw notFound('Ticket');
  const event = await findEventById(pool, reg.event_id);
  const isOwner = reg.user_id === auth.userId;
  const isStaff = !isOwner && (canManageEvent(auth, event) || (await canStaffEvent(pool, auth, event)));
  if (!isOwner && !isStaff) throw notFound('Ticket');
  const ticket = await tickets.findTicketByRegistration(pool, reg.id);
  if (!ticket) throw new AppError(404, 'NO_TICKET', 'No ticket has been issued for this registration');
  return {
    ticket,
    event,
    registration: reg,
    token: isOwner && ticket.status === TICKET_STATUS.ACTIVE ? deriveTicketToken(ticket.token_salt) : null,
  };
}
