import { OUTBOX_TYPES, REGISTRATION_STATUS as RS, WAITLIST_STATUS as WS, TICKET_STATUS, canTransition, REGISTRATION_TRANSITIONS } from '@eventflow/shared';
import { env } from '../config/env.js';
import { pool, withTransaction } from '../config/db.js';
import { findEventById } from '../repositories/event.repository.js';
import { findUserById } from '../repositories/user.repository.js';
import * as regs from '../repositories/registration.repository.js';
import { insertTicket, findTicketByRegistration, setTicketStatus } from '../repositories/ticket.repository.js';
import { enqueueOutbox, findIdempotencyKey, insertIdempotencyKey, insertAudit } from '../repositories/ops.repository.js';
import { AppError, conflict, notFound, unprocessable } from '../middleware/errors.js';
import { evaluateEligibility, cancellationAllowed, hasFreeSeat } from './eligibility.js';
import { canManageEvent } from './authz.service.js';
import { newTicketCredential, sha256 } from './token.service.js';
import { publishOccupancy } from './realtime.service.js';

function assertTransition(from, to) {
  if (!canTransition(REGISTRATION_TRANSITIONS, from, to))
    throw conflict('INVALID_TRANSITION', `Registration cannot move from ${from} to ${to}`);
}

async function moveRegistration(conn, reg, to, { actorId, reason, cancelled = false } = {}) {
  assertTransition(reg.status, to);
  const ok = await regs.transitionRegistration(conn, reg.id, reg.status, to, { cancelled });
  if (!ok) throw conflict('STATE_CONFLICT', 'Registration changed concurrently; retry');
  await regs.insertHistory(conn, { registrationId: reg.id, oldStatus: reg.status, newStatus: to, actorId, reason });
  return { ...reg, status: to, version: reg.version + 1 };
}

export async function issueTicket(conn, registrationId) {
  const cred = newTicketCredential();
  const ticketId = await insertTicket(conn, { registrationId, tokenHash: cred.tokenHash, tokenSalt: cred.tokenSalt });
  return ticketId;
}

/**
 * Atomic registration (blueprint 11). The capacity counter row is locked FOR UPDATE first,
 * state is re-checked inside the lock, and unique(event_id, user_id) is the final guard.
 * Returns { httpStatus, registration } where 200 marks an idempotent replay.
 */
export async function registerForEvent({ auth, eventId, idempotencyKey, body }) {
  const scope = `register:${eventId}`;
  const requestHash = sha256(JSON.stringify({ eventId, accept_terms: body.accept_terms }));

  if (idempotencyKey) {
    const prior = await findIdempotencyKey(pool, { userId: auth.userId, scope, key: idempotencyKey });
    if (prior) {
      if (prior.request_hash !== requestHash)
        throw unprocessable('IDEMPOTENCY_KEY_REUSED', 'Idempotency-Key was used with a different request');
      return { httpStatus: 200, replayed: true, registration: await regs.findRegistration(pool, prior.result_id) };
    }
  }

  const user = await findUserById(pool, auth.userId);
  let counterAfter;
  let outcome;
  try {
    outcome = await withTransaction(async (conn) => {
      const counter = await regs.lockCounter(conn, eventId);
      if (!counter) throw notFound('Event');
      const event = await findEventById(conn, eventId);

      const existing = await regs.findRegistrationByEventUser(conn, eventId, auth.userId);
      if (existing) {
        if (idempotencyKey)
          await insertIdempotencyKey(conn, { userId: auth.userId, scope, key: idempotencyKey, requestHash, resultId: existing.id });
        return { httpStatus: 200, replayed: true, registration: existing };
      }

      const eligibility = evaluateEligibility(event, user);
      if (!eligibility.eligible) {
        const status = eligibility.code === 'NOT_ELIGIBLE' ? 403 : 409;
        throw new AppError(status, eligibility.code, eligibility.message);
      }

      const regId = await regs.insertRegistration(conn, { eventId, userId: auth.userId, status: RS.REQUESTED });
      await regs.insertHistory(conn, { registrationId: regId, oldStatus: null, newStatus: RS.REQUESTED, actorId: auth.userId });
      const reg = { id: regId, event_id: eventId, user_id: auth.userId, status: RS.REQUESTED, version: 1 };

      if (hasFreeSeat(counter)) {
        await moveRegistration(conn, reg, RS.CONFIRMED, { actorId: auth.userId });
        await regs.adjustCounter(conn, eventId, { confirmed: 1 });
        await issueTicket(conn, regId);
        await enqueueOutbox(conn, OUTBOX_TYPES.REGISTRATION_CONFIRMED, { registration_id: regId, event_id: eventId, user_id: auth.userId });
        counter.confirmed_count += 1;
        if (!hasFreeSeat(counter))
          await enqueueOutbox(conn, OUTBOX_TYPES.EVENT_CAPACITY_REACHED, { event_id: eventId, owner_id: event.owner_id });
      } else {
        await moveRegistration(conn, reg, RS.WAITLISTED, { actorId: auth.userId });
        await regs.insertWaitlistEntry(conn, { registrationId: regId, eventId });
        await enqueueOutbox(conn, OUTBOX_TYPES.REGISTRATION_WAITLISTED, { registration_id: regId, event_id: eventId, user_id: auth.userId });
      }
      if (idempotencyKey)
        await insertIdempotencyKey(conn, { userId: auth.userId, scope, key: idempotencyKey, requestHash, resultId: regId });
      counterAfter = counter;
      return { httpStatus: 201, replayed: false, registration: await regs.findRegistration(conn, regId) };
    });
  } catch (err) {
    // Lost a race on unique(event_id,user_id) or the idempotency key: replay the original outcome.
    if (err.code === 'ER_DUP_ENTRY') {
      const existing = await regs.findRegistrationByEventUser(pool, eventId, auth.userId);
      if (existing) return { httpStatus: 200, replayed: true, registration: existing };
    }
    throw err;
  }
  if (counterAfter) publishOccupancy(eventId, counterAfter);
  return outcome;
}

/** Loads a registration the caller may act on: its owner, or a manager of its event. */
async function loadActionable(auth, registrationId) {
  const reg = await regs.findRegistration(pool, registrationId);
  if (!reg) throw notFound('Registration');
  const event = await findEventById(pool, reg.event_id);
  const isOwner = reg.user_id === auth.userId;
  const isManager = canManageEvent(auth, event);
  if (!isOwner && !isManager) throw notFound('Registration');
  return { reg, event, isOwner, isManager };
}

export async function cancelRegistration({ auth, registrationId, reason, requestId }) {
  const { event, isOwner, isManager } = await loadActionable(auth, registrationId);
  let counterAfter;
  const result = await withTransaction(async (conn) => {
    const counter = await regs.lockCounter(conn, event.id); // consistent lock order: counter, then registration
    const reg = await regs.findRegistration(conn, registrationId, { forUpdate: true });
    if (reg.status === RS.CANCELLED) return { registration: reg, replayed: true };
    if (reg.status === RS.CHECKED_IN) throw conflict('ALREADY_CHECKED_IN', 'A checked-in registration cannot be cancelled');
    if (![RS.CONFIRMED, RS.WAITLISTED, RS.OFFERED].includes(reg.status))
      throw conflict('INVALID_TRANSITION', `Registration in status ${reg.status} cannot be cancelled`);
    if (reg.status === RS.CONFIRMED && !isManager && !cancellationAllowed(event))
      throw conflict('CANCELLATION_CUTOFF_PASSED', `Cancellations close ${event.cancellation_cutoff_hours} hours before the event`);

    const from = reg.status;
    let seatReleased = false;
    if (from === RS.CONFIRMED) {
      const ticket = await findTicketByRegistration(conn, reg.id, { forUpdate: true });
      if (ticket && ticket.status === TICKET_STATUS.ACTIVE) await setTicketStatus(conn, ticket.id, TICKET_STATUS.ACTIVE, TICKET_STATUS.REVOKED);
      await regs.adjustCounter(conn, event.id, { confirmed: -1 });
      counter.confirmed_count -= 1;
      seatReleased = true;
    } else {
      const entry = await regs.findWaitlistByRegistration(conn, reg.id, { forUpdate: true });
      if (entry) await regs.setWaitlistStatus(conn, entry.id, entry.status, WS.CANCELLED);
      if (from === RS.OFFERED) {
        await regs.adjustCounter(conn, event.id, { held: -1 });
        counter.held_count -= 1;
        seatReleased = true;
      }
    }
    const updated = await moveRegistration(conn, reg, RS.CANCELLED, {
      actorId: auth.userId,
      reason: isOwner ? 'participant' : 'organizer',
      cancelled: true,
    });
    await enqueueOutbox(conn, OUTBOX_TYPES.REGISTRATION_CANCELLED, {
      registration_id: reg.id,
      event_id: event.id,
      user_id: reg.user_id,
      by_organizer: !isOwner,
    });
    if (seatReleased) await enqueueOutbox(conn, OUTBOX_TYPES.WAITLIST_PROMOTE, { event_id: event.id });
    if (!isOwner)
      await insertAudit(conn, {
        orgId: event.org_id,
        actorId: auth.userId,
        action: 'REGISTRATION_CANCELLED_BY_ORGANIZER',
        resourceType: 'registration',
        resourceId: String(reg.id),
        requestId,
        metadata: { from, reason_text: reason },
      });
    counterAfter = counter;
    return { registration: { ...updated, cancelled_at: new Date() }, replayed: false };
  });
  if (counterAfter) publishOccupancy(event.id, counterAfter);
  return result;
}

/** OFFERED -> CONFIRMED: convert the held seat into a confirmed seat and issue the ticket. */
export async function acceptOffer({ auth, registrationId }) {
  const reg0 = await regs.findRegistration(pool, registrationId);
  if (!reg0 || reg0.user_id !== auth.userId) throw notFound('Registration');
  let counterAfter;
  const result = await withTransaction(async (conn) => {
    const counter = await regs.lockCounter(conn, reg0.event_id);
    const reg = await regs.findRegistration(conn, registrationId, { forUpdate: true });
    if (reg.status === RS.CONFIRMED) return { registration: reg, replayed: true };
    if (reg.status !== RS.OFFERED) throw conflict('NO_ACTIVE_OFFER', 'There is no active offer for this registration');
    const entry = await regs.findWaitlistByRegistration(conn, reg.id, { forUpdate: true });
    if (!entry || entry.status !== WS.OFFERED || new Date(entry.offer_expires_at) <= new Date())
      throw conflict('OFFER_EXPIRED', 'This offer has expired');

    await regs.setWaitlistStatus(conn, entry.id, WS.OFFERED, WS.ACCEPTED);
    await regs.adjustCounter(conn, reg.event_id, { held: -1, confirmed: 1 });
    counter.held_count -= 1;
    counter.confirmed_count += 1;
    const updated = await moveRegistration(conn, reg, RS.CONFIRMED, { actorId: auth.userId, reason: 'offer accepted' });
    await issueTicket(conn, reg.id);
    await enqueueOutbox(conn, OUTBOX_TYPES.OFFER_ACCEPTED, { registration_id: reg.id, event_id: reg.event_id, user_id: reg.user_id });
    counterAfter = counter;
    return { registration: updated, replayed: false };
  });
  if (counterAfter) publishOccupancy(reg0.event_id, counterAfter);
  return result;
}

/**
 * WAITLISTED -> OFFERED for as many free seats as exist. Safe to retry: every offer is made
 * under the counter lock and the FIFO head row lock, so retries cannot double-offer.
 */
export async function promoteWaitlist(eventId, { offerTtlMinutes = env.OFFER_TTL_MINUTES } = {}) {
  return withTransaction(async (conn) => {
    const counter = await regs.lockCounter(conn, eventId);
    if (!counter) return { offers: [] };
    const event = await findEventById(conn, eventId);
    if (!['PUBLISHED', 'CLOSED'].includes(event.status) || new Date(event.starts_at) <= new Date()) return { offers: [] };
    const offers = [];
    while (hasFreeSeat(counter)) {
      const head = await regs.lockWaitlistHead(conn, eventId);
      if (!head) break;
      const expiresAt = new Date(Math.min(Date.now() + offerTtlMinutes * 60_000, new Date(event.starts_at).getTime()));
      await regs.setWaitlistStatus(conn, head.id, WS.WAITING, WS.OFFERED, { offerExpiresAt: expiresAt });
      const reg = await regs.findRegistration(conn, head.registration_id, { forUpdate: true });
      await moveRegistration(conn, reg, RS.OFFERED, { reason: 'seat available' });
      await regs.adjustCounter(conn, eventId, { held: 1 });
      counter.held_count += 1;
      await enqueueOutbox(conn, OUTBOX_TYPES.WAITLIST_OFFERED, {
        registration_id: reg.id,
        event_id: eventId,
        user_id: reg.user_id,
        offer_expires_at: expiresAt.toISOString(),
      });
      offers.push({ registration_id: reg.id, user_id: reg.user_id, offer_expires_at: expiresAt });
    }
    return { offers, counter };
  });
}

/**
 * OFFERED -> EXPIRED. Status and expiry are re-checked under the locks, so each hold is
 * released exactly once even if two workers run concurrently.
 */
export async function expireOffer(waitlistEntryId, registrationId, eventId) {
  return withTransaction(async (conn) => {
    await regs.lockCounter(conn, eventId);
    const reg = await regs.findRegistration(conn, registrationId, { forUpdate: true });
    const entry = await regs.findWaitlistByRegistration(conn, registrationId, { forUpdate: true });
    if (!reg || !entry || entry.id !== waitlistEntryId) return { expired: false };
    if (reg.status !== RS.OFFERED || entry.status !== WS.OFFERED || new Date(entry.offer_expires_at) > new Date())
      return { expired: false };
    await regs.setWaitlistStatus(conn, entry.id, WS.OFFERED, WS.EXPIRED);
    await regs.adjustCounter(conn, eventId, { held: -1 });
    await moveRegistration(conn, reg, RS.EXPIRED, { reason: 'offer expired' });
    await enqueueOutbox(conn, OUTBOX_TYPES.OFFER_EXPIRED, { registration_id: reg.id, event_id: eventId, user_id: reg.user_id });
    await enqueueOutbox(conn, OUTBOX_TYPES.WAITLIST_PROMOTE, { event_id: eventId });
    return { expired: true };
  });
}

export async function expireDueOffers() {
  const due = await regs.findExpiredOffers(pool);
  let expired = 0;
  for (const row of due) {
    const r = await expireOffer(row.id, row.registration_id, row.event_id);
    if (r.expired) expired += 1;
  }
  return { checked: due.length, expired };
}

export async function listMyRegistrations(auth) {
  return regs.listRegistrationsForUser(pool, auth.userId);
}

export async function registrationHistory(auth, registrationId) {
  await loadActionable(auth, registrationId);
  return regs.listHistory(pool, registrationId);
}
