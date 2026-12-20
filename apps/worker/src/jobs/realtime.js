import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';
import { SOCKET_EVENTS, encodeId } from '@eventflow/shared';
import { env } from '@eventflow/api/config/env.js';

let emitter;
function getEmitter() {
  if (!emitter) {
    const client = new Redis(env.REDIS_URL);
    client.on('error', () => {});
    emitter = new Emitter(client);
  }
  return emitter;
}

/** Publishes minimal occupancy data to the authorized event room (via the API's Redis adapter). */
export async function emitOccupancy(eventId, counter) {
  getEmitter()
    .to(`event:${eventId}`)
    .emit(SOCKET_EVENTS.OCCUPANCY, {
      event_id: encodeId('event', eventId),
      capacity: counter.capacity,
      confirmed: counter.confirmed_count,
      held: counter.held_count,
    });
}
