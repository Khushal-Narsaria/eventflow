// Builds the load-test dataset in the disposable test database and writes access tokens for k6.
// Usage (normally via run-load.js): DATABASE_NAME=eventflow_test node tests/load/prepare.js
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { env } from '../../apps/api/src/config/env.js';
import { newTicketCredential, signAccessToken } from '../../apps/api/src/services/token.service.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TOKENS_FILE = path.join(HERE, '.tokens.json');
const DAY = 86400_000;

export const SIZES = {
  bulkOrgs: 20,
  bulkUsers: 5000,
  bulkEvents: 20000,
  publishedShare: 0.25,
  regsPerPastEvent: 10,
  auditRows: 100000,
  participants: 600,
  staff: 10,
  scanTickets: 300,
  mixedEvents: 50,
};

const TABLES = [
  'attendance_forecasts', 'model_registry', 'event_daily_metrics', 'report_jobs', 'audit_logs', 'notifications',
  'outbox_events', 'idempotency_keys', 'refresh_sessions', 'registration_history', 'checkins', 'tickets',
  'capacity_counters', 'waitlist_entries', 'registrations', 'sessions', 'event_staff', 'events', 'memberships',
  'users', 'organizations',
];
const CATEGORIES = ['CONFERENCE', 'WORKSHOP', 'SEMINAR', 'MEETUP', 'CULTURAL', 'SPORTS', 'CAREER_FAIR'];

// Deterministic PRNG so the dataset is identical on every run.
let seed = 20261220;
const rand = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = (a) => a[Math.floor(rand() * a.length)];

async function bulkInsert(table, columns, rows, chunk = 4000) {
  for (let i = 0; i < rows.length; i += chunk) {
    const part = rows.slice(i, i + chunk);
    await pool.query(`INSERT INTO ${table} (${columns.join(', ')}) VALUES ?`, [part]);
  }
}

async function insertUsers(prefix, n, hash) {
  const rows = Array.from({ length: n }, (_, i) => [`${prefix}${String(i + 1).padStart(5, '0')}@load.test`, hash, `${prefix} ${i + 1}`]);
  await bulkInsert('users', ['email', 'password_hash', 'display_name'], rows);
  const [res] = await pool.query('SELECT id FROM users WHERE email LIKE ? ORDER BY id', [`${prefix}%@load.test`]);
  return res.map((r) => r.id);
}

async function tokensFor(userIds) {
  const rows = userIds.map((id) => [id]);
  const out = [];
  for (const [userId] of rows) {
    const [r] = await pool.query(
      "INSERT INTO refresh_sessions (user_id, family_id, token_hash, expires_at) VALUES (?, UUID(), SHA2(UUID(), 256), UTC_TIMESTAMP() + INTERVAL 1 DAY)",
      [userId],
    );
    out.push(signAccessToken({ userId, sessionId: r.insertId }));
  }
  return out;
}

function eventRow(orgId, ownerId, title, status, startsAt, capacity) {
  const open = new Date(startsAt.getTime() - 30 * DAY);
  const close = new Date(startsAt.getTime() - 3600_000);
  return [orgId, ownerId, title, pick(CATEGORIES), 'Main Hall', 'UTC', status, startsAt, new Date(startsAt.getTime() + 3 * 3600_000),
    open, close, capacity, 24];
}
const EVENT_COLS = ['org_id', 'owner_id', 'title', 'category', 'location', 'timezone', 'status', 'starts_at', 'ends_at',
  'registration_open_at', 'registration_close_at', 'capacity', 'cancellation_cutoff_hours'];

export async function prepare() {
  const t0 = Date.now();
  const conn = await pool.getConnection();
  await conn.query('SET FOREIGN_KEY_CHECKS = 0');
  for (const t of TABLES) await conn.query(`TRUNCATE TABLE ${t}`);
  await conn.query('SET FOREIGN_KEY_CHECKS = 1');
  conn.release();
  const hash = bcrypt.hashSync('Load-Test-Password-1', 4);
  const now = Date.now();

  // ---- Bulk background data (realistic table sizes for query plans) ----
  await bulkInsert('organizations', ['name'], Array.from({ length: SIZES.bulkOrgs + 1 }, (_, i) => [i === 0 ? 'Load Test Org' : `Bulk Org ${i}`]));
  const [orgs] = await pool.query('SELECT id FROM organizations ORDER BY id');
  const loadOrg = orgs[0].id;
  const bulkOrgIds = orgs.slice(1).map((o) => o.id);
  const owners = await insertUsers('owner', SIZES.bulkOrgs, hash);
  await bulkInsert('memberships', ['org_id', 'user_id', 'role'], owners.map((u, i) => [bulkOrgIds[i], u, 'ORGANIZER']));
  const bulkUsers = await insertUsers('bulk', SIZES.bulkUsers, hash);

  const events = [];
  for (let i = 0; i < SIZES.bulkEvents; i += 1) {
    const o = i % SIZES.bulkOrgs;
    const published = rand() < SIZES.publishedShare;
    const start = new Date(now + (published ? 1 + rand() * 180 : -(1 + rand() * 540)) * DAY);
    events.push(eventRow(bulkOrgIds[o], owners[o], `Bulk event ${i + 1}`, published ? 'PUBLISHED' : 'COMPLETED', start, 50 + Math.floor(rand() * 250)));
  }
  await bulkInsert('events', EVENT_COLS, events);
  const [evRows] = await pool.query('SELECT id, status, capacity FROM events ORDER BY id');

  const regs = [];
  const counters = [];
  for (const e of evRows) {
    const base = Math.floor(rand() * (SIZES.bulkUsers - 20));
    let confirmed = 0;
    for (let k = 0; k < SIZES.regsPerPastEvent; k += 1) {
      const r = rand();
      const status = e.status === 'PUBLISHED' ? (k < 5 ? 'CONFIRMED' : 'WAITLISTED') : r < 0.6 ? 'CHECKED_IN' : r < 0.85 ? 'CONFIRMED' : 'CANCELLED';
      if (status === 'CONFIRMED' || status === 'CHECKED_IN') confirmed += 1;
      regs.push([e.id, bulkUsers[base + k], status]);
    }
    counters.push([e.id, e.capacity, confirmed, 0]);
  }
  await bulkInsert('registrations', ['event_id', 'user_id', 'status'], regs);
  await bulkInsert('capacity_counters', ['event_id', 'capacity', 'confirmed_count', 'held_count'], counters);
  await pool.query(
    `INSERT INTO waitlist_entries (registration_id, event_id, status)
     SELECT id, event_id, 'WAITING' FROM registrations WHERE status = 'WAITLISTED' ORDER BY id`,
  );
  const audit = Array.from({ length: SIZES.auditRows }, (_, i) => [
    pick(bulkOrgIds), 'EVENT_UPDATED', 'event', `evt_${1 + (i % SIZES.bulkEvents)}`, new Date(now - rand() * 90 * DAY),
  ]);
  await bulkInsert('audit_logs', ['org_id', 'action', 'resource_type', 'resource_id', 'timestamp'], audit);

  // ---- Load-test actors and events ----
  const [organizer] = await insertUsers('organizer', 1, hash);
  const staff = await insertUsers('staff', SIZES.staff, hash);
  const participants = await insertUsers('participant', SIZES.participants, hash);
  await bulkInsert('memberships', ['org_id', 'user_id', 'role'], [[loadOrg, organizer, 'ORGANIZER'], ...staff.map((s) => [loadOrg, s, 'STAFF'])]);
  const start = new Date(now + 10 * DAY);
  const mk = async (title, capacity) => {
    const row = eventRow(loadOrg, organizer, title, 'PUBLISHED', start, capacity);
    row[9] = new Date(now - 3600_000); // registration already open
    const [r] = await pool.query(`INSERT INTO events (${EVENT_COLS.join(', ')}) VALUES (?)`, [row]);
    await pool.query('INSERT INTO capacity_counters (event_id, capacity) VALUES (?, ?)', [r.insertId, capacity]);
    return r.insertId;
  };
  const rushEvent = await mk('Load: 100-seat rush', 100);
  const scanEvent = await mk('Load: check-in desk', 1000);
  const mixedEvents = [];
  for (let i = 0; i < SIZES.mixedEvents; i += 1) mixedEvents.push(await mk(`Load: mixed traffic ${i + 1}`, 10000));
  await bulkInsert('event_staff', ['event_id', 'user_id'], staff.map((s) => [scanEvent, s]));

  // Confirmed registrations with real ticket credentials for the scan scenarios.
  const ticketTokens = [];
  for (let i = 0; i < SIZES.scanTickets; i += 1) {
    const [r] = await pool.query("INSERT INTO registrations (event_id, user_id, status) VALUES (?, ?, 'CONFIRMED')", [scanEvent, participants[i]]);
    const c = newTicketCredential();
    await pool.query('INSERT INTO tickets (registration_id, token_hash, token_salt) VALUES (?, ?, ?)', [r.insertId, c.tokenHash, c.tokenSalt]);
    ticketTokens.push(c.token);
  }
  await pool.query('UPDATE capacity_counters SET confirmed_count = ? WHERE event_id = ?', [SIZES.scanTickets, scanEvent]);

  const tokens = {
    created_at: new Date().toISOString(),
    rush_event: `evt_${rushEvent}`,
    scan_event: `evt_${scanEvent}`,
    mixed_events: mixedEvents.map((id) => `evt_${id}`),
    organizer: (await tokensFor([organizer]))[0],
    staff: await tokensFor(staff),
    participants: await tokensFor(participants),
    tickets: ticketTokens,
  };
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(tokens));
  const [[counts]] = await pool.query(
    `SELECT (SELECT COUNT(*) FROM events) AS events, (SELECT COUNT(*) FROM registrations) AS registrations,
            (SELECT COUNT(*) FROM waitlist_entries) AS waitlist_entries, (SELECT COUNT(*) FROM audit_logs) AS audit_logs,
            (SELECT COUNT(*) FROM users) AS users`,
  );
  await pool.query('ANALYZE TABLE events, registrations, waitlist_entries, audit_logs, capacity_counters');
  return { dataset: counts, seconds: (Date.now() - t0) / 1000, database: env.DATABASE_NAME, ids: { rushEvent, scanEvent, mixedEvents } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  prepare()
    .then((r) => console.log(JSON.stringify(r)))
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    })
    .finally(closePool);
}
