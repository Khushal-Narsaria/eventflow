import { pool } from '@eventflow/api/config/db.js';
import { query, one } from '@eventflow/api/repositories/base.js';
import { sendMail } from './mailer.js';

// Message content never includes ticket credentials; participants open their dashboard.
const TEMPLATES = {
  REGISTRATION_CONFIRMED: (e) => ({
    subject: `You're registered: ${e.title}`,
    text: `Your seat for "${e.title}" is confirmed. Your QR ticket is available in your EventFlow dashboard.`,
  }),
  REGISTRATION_WAITLISTED: (e) => ({
    subject: `Waitlisted: ${e.title}`,
    text: `"${e.title}" is full. You are on the waitlist and will be notified if a seat opens.`,
  }),
  REGISTRATION_CANCELLED: (e, p) => ({
    subject: `Registration cancelled: ${e.title}`,
    text: p.by_organizer
      ? `The organizer cancelled your registration for "${e.title}".`
      : `Your registration for "${e.title}" has been cancelled.`,
  }),
  WAITLIST_OFFERED: (e, p) => ({
    subject: `A seat opened: ${e.title}`,
    text: `A seat is being held for you at "${e.title}". Accept it in your dashboard before ${p.offer_expires_at}.`,
  }),
  OFFER_ACCEPTED: (e) => ({
    subject: `Seat confirmed: ${e.title}`,
    text: `You accepted the offer for "${e.title}". Your QR ticket is in your dashboard.`,
  }),
  OFFER_EXPIRED: (e) => ({
    subject: `Offer expired: ${e.title}`,
    text: `The seat offer for "${e.title}" expired and was released to the next person in line.`,
  }),
  EVENT_CANCELLED: (e) => ({
    subject: `Event cancelled: ${e.title}`,
    text: `"${e.title}" has been cancelled by the organizer. Reason: ${e.cancel_reason || 'not specified'}.`,
  }),
  ORGANIZER_EVENT_CANCELLED: (e, p) => ({
    subject: `Cancellation sent: ${e.title}`,
    text: `"${e.title}" was cancelled; ${p.user_ids?.length ?? 0} registrants are being notified.`,
  }),
  ORGANIZER_CAPACITY_REACHED: (e) => ({
    subject: `Sold out: ${e.title}`,
    text: `"${e.title}" has reached capacity. New registrations now join the waitlist.`,
  }),
  ORGANIZER_EVENT_PUBLISHED: (e) => ({
    subject: `Published: ${e.title}`,
    text: `"${e.title}" is now live in the public catalog.`,
  }),
};

/**
 * Creates the in-app notification and sends the email exactly once per dedupe key.
 * Safe under at-least-once delivery: a retried job finds the existing row and only sends
 * if the previous attempt failed before marking it sent.
 */
export async function notifyUser({ userId, type, eventId, payload = {}, dedupeKey }) {
  const event = await one(pool, 'SELECT id, title, cancel_reason FROM events WHERE id = ?', [eventId]);
  const user = await one(pool, 'SELECT email FROM users WHERE id = ?', [userId]);
  if (!event || !user) return { sent: false };
  const body = { event_id: `evt_${event.id}`, event_title: event.title, ...payload };
  await query(pool, 'INSERT IGNORE INTO notifications (user_id, type, payload_json, dedupe_key) VALUES (?, ?, ?, ?)', [
    userId,
    type,
    JSON.stringify(body),
    dedupeKey,
  ]);
  const row = await one(pool, 'SELECT id, sent_at FROM notifications WHERE dedupe_key = ?', [dedupeKey]);
  if (row.sent_at) return { sent: false, duplicate: true };
  const tpl = TEMPLATES[type](event, payload);
  await sendMail({ to: user.email, subject: tpl.subject, text: tpl.text, dedupeKey });
  await query(pool, 'UPDATE notifications SET sent_at = UTC_TIMESTAMP(3) WHERE id = ? AND sent_at IS NULL', [row.id]);
  return { sent: true };
}
