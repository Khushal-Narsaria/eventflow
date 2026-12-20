import { OUTBOX_TYPES as T } from '@eventflow/shared';
import { pool } from '@eventflow/api/config/db.js';
import { waitingEventIds } from '@eventflow/api/repositories/registration.repository.js';
import { promoteWaitlist, expireDueOffers } from '@eventflow/api/services/registration.service.js';
import { refreshDailyMetrics } from '@eventflow/api/repositories/analytics.repository.js';
import { notifyUser } from '../notifications/notify.js';
import { runReportExport, expireReportArtifacts } from './reportExport.js';
import { emitOccupancy } from './realtime.js';
import { logger } from '../logger.js';

const key = (data, userId, suffix = '') => `outbox:${data.outbox_id}:${userId}${suffix}`;

const notifyParticipant = (type) => async (data) =>
  notifyUser({
    userId: data.user_id,
    type,
    eventId: data.event_id,
    payload: data.offer_expires_at ? { offer_expires_at: data.offer_expires_at } : { by_organizer: Boolean(data.by_organizer) },
    dedupeKey: key(data, data.user_id),
  });

async function promote(data) {
  const { offers, counter } = await promoteWaitlist(data.event_id);
  if (counter) await emitOccupancy(data.event_id, counter);
  logger.info({ event_id: data.event_id, offers: offers.length }, 'waitlist promotion');
  return { offers: offers.length };
}

export const handlers = {
  [T.REGISTRATION_CONFIRMED]: notifyParticipant('REGISTRATION_CONFIRMED'),
  [T.REGISTRATION_WAITLISTED]: notifyParticipant('REGISTRATION_WAITLISTED'),
  [T.REGISTRATION_CANCELLED]: notifyParticipant('REGISTRATION_CANCELLED'),
  [T.WAITLIST_OFFERED]: notifyParticipant('WAITLIST_OFFERED'),
  [T.OFFER_ACCEPTED]: notifyParticipant('OFFER_ACCEPTED'),
  [T.OFFER_EXPIRED]: notifyParticipant('OFFER_EXPIRED'),
  [T.WAITLIST_PROMOTE]: promote,

  [T.EVENT_CANCELLED]: async (data) => {
    for (const userId of data.user_ids || []) {
      await notifyUser({ userId, type: 'EVENT_CANCELLED', eventId: data.event_id, dedupeKey: key(data, userId) });
    }
    await notifyUser({
      userId: data.owner_id,
      type: 'ORGANIZER_EVENT_CANCELLED',
      eventId: data.event_id,
      payload: { user_ids: data.user_ids },
      dedupeKey: key(data, data.owner_id, ':organizer'),
    });
  },
  [T.EVENT_CAPACITY_REACHED]: (data) =>
    notifyUser({ userId: data.owner_id, type: 'ORGANIZER_CAPACITY_REACHED', eventId: data.event_id, dedupeKey: key(data, data.owner_id) }),
  [T.EVENT_PUBLISHED]: (data) =>
    notifyUser({ userId: data.owner_id, type: 'ORGANIZER_EVENT_PUBLISHED', eventId: data.event_id, dedupeKey: key(data, data.owner_id) }),

  [T.CHECKIN_RECORDED]: async (data) => {
    await refreshDailyMetrics(pool, data.event_id); // idempotent upsert
  },
  [T.REPORT_REQUESTED]: (data) => runReportExport(data.report_id),

  // ---- scheduled maintenance jobs ----
  'expire-offers': () => expireDueOffers(),
  'expire-reports': () => expireReportArtifacts(),
  'refresh-metrics': async () => {
    const [rows] = await pool.query("SELECT id FROM events WHERE status IN ('PUBLISHED','CLOSED','COMPLETED')");
    for (const r of rows) await refreshDailyMetrics(pool, r.id);
    return { events: rows.length };
  },
  'promote-sweep': async () => {
    // Safety net: promote any event with free seats and a waiting queue (e.g. after a crash).
    const rows = await waitingEventIds(pool);
    for (const r of rows) await promote({ event_id: r.event_id });
    return { events: rows.length };
  },
};

export async function processJob(job) {
  const handler = handlers[job.name];
  if (!handler) throw new Error(`No handler for job ${job.name}`);
  const started = Date.now();
  const result = await handler(job.data);
  logger.info({ job_id: job.id, job: job.name, attempt: job.attemptsMade + 1, ms: Date.now() - started }, 'job done');
  return result ?? null;
}
