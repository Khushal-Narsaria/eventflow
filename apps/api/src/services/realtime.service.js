import { Server } from 'socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import { SOCKET_EVENTS, decodeId, encodeId } from '@eventflow/shared';
import { env } from '../config/env.js';
import { pool } from '../config/db.js';
import { logger } from '../config/logger.js';
import { findEventById } from '../repositories/event.repository.js';
import { verifyAccessToken } from './token.service.js';
import { loadAuthContext, canStaffEvent } from './authz.service.js';

let io = null;
export const eventRoom = (eventId) => `event:${eventId}`;

/**
 * Authenticated live channels. Every subscription is authorized against the database
 * (organizer/admin of the event's org or assigned staff). Clients re-subscribe on reconnect
 * and refetch a REST snapshot to cover missed messages.
 */
export function attachRealtime(httpServer) {
  io = new Server(httpServer, {
    cors: { origin: env.WEB_ORIGINS, credentials: true },
    serveClient: false,
  });
  const pub = new Redis(env.REDIS_URL);
  const sub = pub.duplicate();
  pub.on('error', () => {});
  sub.on('error', () => {});
  io.adapter(createAdapter(pub, sub));

  io.use(async (socket, next) => {
    try {
      const claims = verifyAccessToken(socket.handshake.auth?.token || '');
      const auth = await loadAuthContext(claims.sub, claims.sid);
      if (!auth) return next(new Error('UNAUTHENTICATED'));
      socket.data.auth = auth;
      next();
    } catch {
      next(new Error('UNAUTHENTICATED'));
    }
  });

  io.on('connection', (socket) => {
    socket.on(SOCKET_EVENTS.SUBSCRIBE, async ({ event_id: publicId } = {}, ack = () => {}) => {
      try {
        const eventId = decodeId('event', publicId);
        const event = eventId && (await findEventById(pool, eventId));
        if (!event || !(await canStaffEvent(pool, socket.data.auth, event))) return ack({ ok: false, error: 'FORBIDDEN' });
        await socket.join(eventRoom(eventId));
        ack({ ok: true });
      } catch (err) {
        logger.warn({ err: err.message }, 'socket subscribe failed');
        ack({ ok: false, error: 'INTERNAL' });
      }
    });
    socket.on(SOCKET_EVENTS.UNSUBSCRIBE, ({ event_id: publicId } = {}) => {
      const eventId = decodeId('event', publicId);
      if (eventId) socket.leave(eventRoom(eventId));
    });
  });
  return io;
}

/** Publish minimal, PII-free data after commit. No-op when no socket server is attached. */
export function publishCheckin(eventId, data) {
  io?.to(eventRoom(eventId)).emit(SOCKET_EVENTS.CHECKIN, { event_id: encodeId('event', eventId), ...data });
}

export function publishOccupancy(eventId, counter, extra = {}) {
  io?.to(eventRoom(eventId)).emit(SOCKET_EVENTS.OCCUPANCY, {
    event_id: encodeId('event', eventId),
    capacity: counter.capacity,
    confirmed: counter.confirmed_count,
    held: counter.held_count,
    ...extra,
  });
}

export async function closeRealtime() {
  if (io) await new Promise((resolve) => io.close(resolve));
  io = null;
}
