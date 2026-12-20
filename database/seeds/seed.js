#!/usr/bin/env node
// Seeds fictional demo data through the real domain services (so counters, tickets and
// history stay consistent). Usage: npm run db:seed [-- --reset]
import bcrypt from 'bcryptjs';
import { fileURLToPath } from 'node:url';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { query } from '../../apps/api/src/repositories/base.js';
import { loadAuthContext } from '../../apps/api/src/services/authz.service.js';
import { registerForEvent, cancelRegistration } from '../../apps/api/src/services/registration.service.js';
import { checkIn } from '../../apps/api/src/services/checkin.service.js';
import { refreshDailyMetrics } from '../../apps/api/src/repositories/analytics.repository.js';
import { deriveTicketToken } from '../../apps/api/src/services/token.service.js';

export const DEMO_PASSWORD = 'EventFlow!2026';
const DAY = 86400_000;
const HOUR = 3600_000;

const TABLES = [
  'attendance_forecasts', 'model_registry', 'event_daily_metrics', 'report_jobs', 'audit_logs', 'notifications',
  'outbox_events', 'idempotency_keys', 'refresh_sessions', 'registration_history', 'checkins', 'tickets',
  'capacity_counters', 'waitlist_entries', 'registrations', 'sessions', 'event_staff', 'events', 'memberships',
  'users', 'organizations',
];

async function reset() {
  await pool.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const t of TABLES) await pool.query(`TRUNCATE TABLE ${t}`); // TRUNCATE bypasses the audit triggers
  await pool.query('SET FOREIGN_KEY_CHECKS = 1');
}

async function insertUser(email, name, hash) {
  const res = await query(null, 'INSERT INTO users (email, password_hash, display_name) VALUES (?, ?, ?)', [email, hash, name]);
  return res.insertId;
}

/** Auth context for service calls (a refresh session row is needed by the auth check). */
async function authFor(userId) {
  const res = await query(
    null,
    "INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at) VALUES (?, UUID(), SHA2(UUID(), 256), UTC_TIMESTAMP() + INTERVAL 1 HOUR)",
    [userId],
  );
  return loadAuthContext(userId, res.insertId);
}

async function insertEvent(e) {
  const res = await query(
    null,
    `INSERT INTO events (org_id, owner_id, title, description, category, location, location_type, timezone, status,
       starts_at, ends_at, registration_open_at, registration_close_at, capacity, cancellation_cutoff_hours, eligible_email_domain)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      e.org, e.owner, e.title, e.description, e.category, e.location, e.locationType || 'IN_PERSON', e.timezone || 'Asia/Kolkata',
      e.status, e.starts, e.ends, e.open, e.close, e.capacity, e.cutoff ?? 24, e.domain ?? null,
    ],
  );
  await query(null, 'INSERT INTO capacity_counters (event_id, capacity) VALUES (?, ?)', [res.insertId, e.capacity]);
  return res.insertId;
}

export async function seed({ log = console.log } = {}) {
  const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM organizations');
  if (n > 0) {
    log('[seed] database already has data; run with --reset to recreate demo data');
    return null;
  }
  const now = Date.now();
  const hash = await bcrypt.hash(DEMO_PASSWORD, 12);

  const org1 = (await query(null, 'INSERT INTO organizations (name) VALUES (?)', ['Northbridge University Events Office'])).insertId;
  const org2 = (await query(null, 'INSERT INTO organizations (name) VALUES (?)', ['Harborview Tech Summit'])).insertId;

  const admin = await insertUser('admin@northbridge.test', 'Asha Admin', hash);
  const organizer = await insertUser('organizer@northbridge.test', 'Omar Organizer', hash);
  const staff = await insertUser('staff@northbridge.test', 'Sam Staff', hash);
  const organizer2 = await insertUser('organizer@harborview.test', 'Hana Harborview', hash);
  const participant = await insertUser('participant@northbridge.test', 'Priya Participant', hash);
  const outsider = await insertUser('guest@example.test', 'Gabe Guest', hash);

  const memberships = [
    [org1, admin, 'ADMIN'],
    [org1, organizer, 'ORGANIZER'],
    [org1, staff, 'STAFF'],
    [org2, organizer2, 'ORGANIZER'],
    [org2, organizer2, 'ADMIN'],
  ];
  for (const [o, u, r] of memberships) await query(null, 'INSERT INTO memberships (org_id, user_id, role) VALUES (?, ?, ?)', [o, u, r]);

  const students = [];
  for (let i = 1; i <= 140; i += 1) {
    students.push(await insertUser(`student${String(i).padStart(3, '0')}@northbridge.test`, `Student ${String(i).padStart(3, '0')}`, hash));
  }

  const common = { org: org1, owner: organizer };
  const symposium = await insertEvent({
    ...common,
    title: 'Campus AI Symposium',
    description: 'Talks and posters on applied machine learning from student and faculty researchers.',
    category: 'CONFERENCE',
    location: 'Main Auditorium, North Campus',
    status: 'PUBLISHED',
    starts: new Date(now + 14 * DAY),
    ends: new Date(now + 14 * DAY + 8 * HOUR),
    open: new Date(now - 7 * DAY),
    close: new Date(now + 14 * DAY - HOUR),
    capacity: 100,
  });
  const workshop = await insertEvent({
    ...common,
    title: 'Data Visualization Workshop',
    description: 'Hands-on session: building clear charts with Python and SQL. Bring a laptop.',
    category: 'WORKSHOP',
    location: 'Lab 204, Science Block',
    status: 'PUBLISHED',
    starts: new Date(now + 6 * DAY),
    ends: new Date(now + 6 * DAY + 3 * HOUR),
    open: new Date(now - 10 * DAY),
    close: new Date(now + 6 * DAY - 2 * HOUR),
    capacity: 30,
  });
  const funRun = await insertEvent({
    ...common,
    title: 'Morning 5K Fun Run',
    description: 'Open to Northbridge accounts only. Check-in at the stadium gate.',
    category: 'SPORTS',
    location: 'University Stadium',
    status: 'PUBLISHED',
    // Starts an hour after seeding: the gate is open, so seeded check-ins precede the start like real arrivals.
    starts: new Date(now + HOUR),
    ends: new Date(now + 4 * HOUR),
    open: new Date(now - 5 * DAY),
    close: new Date(now + 30 * 60_000),
    capacity: 50,
    cutoff: 12,
    domain: 'northbridge.test',
  });
  const careerFair = await insertEvent({
    ...common,
    title: 'Spring Career Fair',
    description: 'Employers from analytics, software and consulting meet students.',
    category: 'CAREER_FAIR',
    location: 'Sports Complex Hall B',
    status: 'PUBLISHED',
    starts: new Date(now + 30 * DAY),
    ends: new Date(now + 30 * DAY + 6 * HOUR),
    open: new Date(now - DAY),
    close: new Date(now + 30 * DAY - HOUR),
    capacity: 120,
  });
  await insertEvent({
    ...common,
    title: 'Cultural Night (draft)',
    description: 'Music, dance and food from student societies.',
    category: 'CULTURAL',
    location: 'Open Air Theatre',
    status: 'DRAFT',
    starts: new Date(now + 45 * DAY),
    ends: new Date(now + 45 * DAY + 4 * HOUR),
    open: new Date(now + 5 * DAY),
    close: new Date(now + 44 * DAY),
    capacity: 300,
  });
  const meetup = await insertEvent({
    org: org2,
    owner: organizer2,
    title: 'Harborview Cloud Meetup',
    description: 'Lightning talks on serverless and data pipelines.',
    category: 'MEETUP',
    location: 'Harborview Co-working, Level 3',
    locationType: 'HYBRID',
    timezone: 'Europe/London',
    status: 'PUBLISHED',
    starts: new Date(now + 9 * DAY),
    ends: new Date(now + 9 * DAY + 2 * HOUR),
    open: new Date(now - 3 * DAY),
    close: new Date(now + 9 * DAY - HOUR),
    capacity: 40,
  });

  await query(null, 'INSERT INTO sessions (event_id, title, starts_at, ends_at, location) VALUES (?, ?, ?, ?, ?), (?, ?, ?, ?, ?)', [
    symposium, 'Keynote: Responsible ML', new Date(now + 14 * DAY), new Date(now + 14 * DAY + HOUR), 'Main Auditorium',
    symposium, 'Poster session', new Date(now + 14 * DAY + 2 * HOUR), new Date(now + 14 * DAY + 4 * HOUR), 'Atrium',
  ]);
  for (const ev of [symposium, workshop, funRun, careerFair]) await query(null, 'INSERT INTO event_staff (event_id, user_id) VALUES (?, ?)', [ev, staff]);

  const reg = async (userId, eventId) => {
    const auth = await authFor(userId);
    return (await registerForEvent({ auth, eventId, body: { accept_terms: true } })).registration;
  };

  // Symposium: 62 registrations; a few cancellations.
  for (const s of students.slice(0, 62)) await reg(s, symposium);
  await reg(participant, symposium);
  // Workshop: full (30) plus a waitlist of 8.
  for (const s of students.slice(62, 100)) await reg(s, workshop);
  // Fun run: 40 registrations, 25 checked in (demo for the staff console).
  const runRegs = [];
  for (const s of students.slice(100, 140)) runRegs.push(await reg(s, funRun));
  await reg(participant, funRun);
  // Career fair: participant registered.
  await reg(participant, careerFair);
  // Cross-tenant event: a few registrations.
  for (const s of students.slice(0, 5)) await reg(s, meetup);

  const symRows = await query(null, "SELECT id, user_id FROM registrations WHERE event_id = ? AND status = 'CONFIRMED' ORDER BY id LIMIT 4", [symposium]);
  for (const r of symRows) await cancelRegistration({ auth: await authFor(r.user_id), registrationId: r.id });

  const staffAuth = await authFor(staff);
  for (const r of runRegs.slice(0, 25)) {
    const t = await query(null, 'SELECT token_salt FROM tickets WHERE registration_id = ?', [r.id]);
    await checkIn({ auth: staffAuth, eventId: funRun, body: { ticket_token: deriveTicketToken(t[0].token_salt) } });
  }

  // Spread registration timestamps over the registration window so trend charts are realistic.
  for (const [eventId, days] of [[symposium, 7], [workshop, 10], [funRun, 5], [meetup, 3]]) {
    const rows = await query(null, 'SELECT id FROM registrations WHERE event_id = ? ORDER BY id', [eventId]);
    for (let i = 0; i < rows.length; i += 1) {
      const t = new Date(now - days * DAY + Math.floor(((i + 1) / (rows.length + 1)) * days * DAY));
      await query(null, 'UPDATE registrations SET created_at = ? WHERE id = ?', [t, rows[i].id]);
      await query(null, 'UPDATE registration_history SET occurred_at = ? WHERE registration_id = ? AND occurred_at > ?', [t, rows[i].id, t]);
    }
  }

  for (const ev of [symposium, workshop, funRun, careerFair, meetup]) await refreshDailyMetrics(pool, ev);
  // Seed side effects are not real notifications: mark the outbox as already delivered.
  await query(null, 'UPDATE outbox_events SET published_at = UTC_TIMESTAMP(3) WHERE published_at IS NULL');
  await query(null, 'UPDATE refresh_sessions SET revoked_at = UTC_TIMESTAMP(3)');

  log('[seed] demo data created. Accounts (password: EventFlow!2026):');
  log('  admin@northbridge.test       - administrator (Northbridge)');
  log('  organizer@northbridge.test   - organizer (Northbridge)');
  log('  staff@northbridge.test       - check-in staff (Northbridge)');
  log('  organizer@harborview.test    - organizer + admin (Harborview, second tenant)');
  log('  participant@northbridge.test - participant');
  log('  guest@example.test           - participant without a Northbridge address');
  log('  student001..140@northbridge.test - synthetic participants');
  return { org1, org2, symposium, workshop, funRun, careerFair, meetup, users: { admin, organizer, staff, organizer2, participant, outsider } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    if (process.argv.includes('--reset')) await reset();
    await seed();
  })()
    .catch((err) => {
      console.error('[seed] failed:', err.message);
      process.exitCode = 1;
    })
    .finally(async () => {
      await closeRedis();
      await closePool();
    });
}
