import request from 'supertest';
import bcrypt from 'bcryptjs';
import { pool } from '../../apps/api/src/config/db.js';
import { getRedis } from '../../apps/api/src/config/redis.js';
import { createApp } from '../../apps/api/src/app.js';
import { signAccessToken } from '../../apps/api/src/services/token.service.js';

export const app = createApp();
export const api = () => request(app);
export const PASSWORD = 'Correct-Horse-42';
const PASSWORD_HASH = bcrypt.hashSync(PASSWORD, 4);
const DAY = 86400_000;

const TABLES = [
  'attendance_forecasts', 'model_registry', 'event_daily_metrics', 'report_jobs', 'audit_logs', 'notifications',
  'outbox_events', 'idempotency_keys', 'refresh_sessions', 'registration_history', 'checkins', 'tickets',
  'capacity_counters', 'waitlist_entries', 'registrations', 'sessions', 'event_staff', 'events', 'memberships',
  'users', 'organizations',
];

export async function resetDb() {
  const conn = await pool.getConnection();
  try {
    await conn.query('SET FOREIGN_KEY_CHECKS = 0');
    for (const t of TABLES) await conn.query(`TRUNCATE TABLE ${t}`);
    await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally {
    conn.release();
  }
  await getRedis().flushdb();
}

let seq = 0;
export async function createOrg(name = `Org ${++seq}`) {
  const [res] = await pool.query('INSERT INTO organizations (name) VALUES (?)', [name]);
  return res.insertId;
}

export async function createUser({ email, name, roles = [], status = 'ACTIVE' } = {}) {
  seq += 1;
  const [res] = await pool.query('INSERT INTO users (email, password_hash, display_name, status) VALUES (?, ?, ?, ?)', [
    email || `user${seq}-${Date.now()}@test.example`,
    PASSWORD_HASH,
    name || `User ${seq}`,
    status,
  ]);
  for (const { orgId, role } of roles) {
    await pool.query('INSERT INTO memberships (org_id, user_id, role) VALUES (?, ?, ?)', [orgId, res.insertId, role]);
  }
  return res.insertId;
}

/** Access token backed by a real refresh-session row (as after a login). */
export async function tokenFor(userId) {
  const [res] = await pool.query(
    "INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at) VALUES (?, UUID(), SHA2(UUID(), 256), UTC_TIMESTAMP() + INTERVAL 1 DAY)",
    [userId],
  );
  return signAccessToken({ userId, sessionId: res.insertId });
}

export async function createEvent({ orgId, ownerId, capacity = 10, status = 'PUBLISHED', ...overrides }) {
  const now = Date.now();
  const e = {
    title: 'Test Event',
    category: 'WORKSHOP',
    timezone: 'UTC',
    starts_at: new Date(now + 10 * DAY),
    ends_at: new Date(now + 10 * DAY + 3 * 3600_000),
    registration_open_at: new Date(now - DAY),
    registration_close_at: new Date(now + 9 * DAY),
    cancellation_cutoff_hours: 24,
    eligible_email_domain: null,
    ...overrides,
  };
  const [res] = await pool.query(
    `INSERT INTO events (org_id, owner_id, title, category, timezone, status, starts_at, ends_at, registration_open_at,
       registration_close_at, capacity, cancellation_cutoff_hours, eligible_email_domain)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [orgId, ownerId, e.title, e.category, e.timezone, status, e.starts_at, e.ends_at, e.registration_open_at,
      e.registration_close_at, capacity, e.cancellation_cutoff_hours, e.eligible_email_domain],
  );
  await pool.query('INSERT INTO capacity_counters (event_id, capacity) VALUES (?, ?)', [res.insertId, capacity]);
  return res.insertId;
}

export const bearer = (token) => ({ Authorization: `Bearer ${token}` });

export async function counter(eventId) {
  const [[row]] = await pool.query('SELECT capacity, confirmed_count, held_count FROM capacity_counters WHERE event_id = ?', [eventId]);
  return row;
}

export async function statusCounts(eventId) {
  const [rows] = await pool.query('SELECT status, COUNT(*) AS n FROM registrations WHERE event_id = ? GROUP BY status', [eventId]);
  return Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
}

/** A standard tenant: org, organizer, staff (assigned), participant and one published event. */
export async function tenant({ capacity = 10, domain } = {}) {
  const orgId = await createOrg();
  const organizer = await createUser({ roles: [{ orgId, role: 'ORGANIZER' }] });
  const admin = await createUser({ roles: [{ orgId, role: 'ADMIN' }] });
  const staff = await createUser({ roles: [{ orgId, role: 'STAFF' }] });
  const participant = await createUser();
  const eventId = await createEvent({ orgId, ownerId: organizer, capacity, eligible_email_domain: domain ?? null });
  await pool.query('INSERT INTO event_staff (event_id, user_id) VALUES (?, ?)', [eventId, staff]);
  return {
    orgId,
    eventId,
    evt: `evt_${eventId}`,
    ids: { organizer, admin, staff, participant },
    tokens: {
      organizer: await tokenFor(organizer),
      admin: await tokenFor(admin),
      staff: await tokenFor(staff),
      participant: await tokenFor(participant),
    },
  };
}

export async function registerVia(token, evt, key) {
  const req = api().post(`/events/${evt}/register`).set(bearer(token)).send({ accept_terms: true });
  if (key) req.set('Idempotency-Key', key);
  return req;
}

export async function ticketTokenFor(token, regId) {
  const res = await api().get(`/registrations/${regId}/ticket`).set(bearer(token));
  return res.body.ticket_token;
}

export function percentile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
}
