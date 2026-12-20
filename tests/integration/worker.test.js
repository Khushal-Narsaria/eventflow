import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue } from 'bullmq';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { env } from '../../apps/api/src/config/env.js';
import { closeRedis, createBullConnection } from '../../apps/api/src/config/redis.js';
import { publishPending } from '../../apps/worker/src/outbox/publisher.js';
import { notifyUser } from '../../apps/worker/src/notifications/notify.js';
import { sentMail } from '../../apps/worker/src/notifications/mailer.js';
import { handlers } from '../../apps/worker/src/jobs/handlers.js';
import { runReportExport } from '../../apps/worker/src/jobs/reportExport.js';
import { api, bearer, counter, createUser, resetDb, statusCounts, tenant, tokenFor, registerVia } from './helpers.js';

const queue = new Queue('eventflow-test-jobs', { connection: createBullConnection() });

describe('worker reliability (blueprint 12)', () => {
  beforeEach(async () => {
    await resetDb();
    await queue.obliterate({ force: true });
    sentMail.length = 0;
  });
  afterAll(async () => {
    await queue.close();
    await closeRedis();
    await closePool();
  });

  it('publishes each outbox row once, with the outbox id as a stable job id (crash recovery)', async () => {
    const t = await tenant();
    await registerVia(t.tokens.participant, t.evt);
    // Simulate a crash after enqueue but before published_at was written.
    await publishPending(queue);
    await pool.query('UPDATE outbox_events SET published_at = NULL');
    await publishPending(queue);
    const jobs = await queue.getJobs(['waiting', 'delayed', 'active', 'completed']);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM outbox_events');
    expect(jobs).toHaveLength(n);
    expect(new Set(jobs.map((j) => j.id)).size).toBe(n);
    const [[{ pending }]] = await pool.query('SELECT COUNT(*) AS pending FROM outbox_events WHERE published_at IS NULL');
    expect(pending).toBe(0);
  });

  it('deduplicates notifications under duplicate delivery and retries after a failed send', async () => {
    const t = await tenant();
    const payload = { userId: t.ids.participant, type: 'REGISTRATION_CONFIRMED', eventId: t.eventId, dedupeKey: 'outbox:1:x' };
    await Promise.all([notifyUser(payload), notifyUser(payload), notifyUser(payload)]);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM notifications');
    expect(n).toBe(1);

    // A previous attempt that inserted the row but crashed before sending is completed by the retry.
    await pool.query(
      "INSERT INTO notifications (user_id, type, payload_json, dedupe_key) VALUES (?, 'OFFER_EXPIRED', JSON_OBJECT(), 'outbox:2:x')",
      [t.ids.participant],
    );
    const retry = await notifyUser({ ...payload, type: 'OFFER_EXPIRED', dedupeKey: 'outbox:2:x' });
    expect(retry.sent).toBe(true);
    const again = await notifyUser({ ...payload, type: 'OFFER_EXPIRED', dedupeKey: 'outbox:2:x' });
    expect(again.duplicate).toBe(true);
    expect(sentMail.filter((m) => m.dedupeKey === 'outbox:2:x')).toHaveLength(1);
  });

  it('promotion and expiry handlers are idempotent when redelivered', async () => {
    const t = await tenant({ capacity: 1 });
    const u2 = await createUser();
    const tok2 = await tokenFor(u2);
    const a = await registerVia(t.tokens.participant, t.evt);
    await registerVia(tok2, t.evt);
    await api().post(`/registrations/${a.body.registration_id}/cancel`).set(bearer(t.tokens.participant)).send({});
    await Promise.all([handlers.WAITLIST_PROMOTE({ event_id: t.eventId }), handlers.WAITLIST_PROMOTE({ event_id: t.eventId })]);
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 0, held_count: 1 });
    await pool.query("UPDATE waitlist_entries SET offer_expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE status = 'OFFERED'");
    await Promise.all([handlers['expire-offers'](), handlers['expire-offers']()]);
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 0, held_count: 0 });
    expect(await statusCounts(t.eventId)).toEqual({ CANCELLED: 1, EXPIRED: 1 });
  });

  it('exports CSV with keyset pagination, neutralizes formula injection, and authorizes download', async () => {
    const t = await tenant();
    const evil = await createUser({ name: '=HYPERLINK("http://evil.example","x")' });
    await registerVia(await tokenFor(evil), t.evt);
    await registerVia(t.tokens.participant, t.evt);
    const created = await api().post('/reports').set(bearer(t.tokens.organizer)).send({ event_id: t.evt, type: 'REGISTRATIONS_CSV' });
    expect(created.status).toBe(201);
    const reportId = Number(created.body.id.slice(4));
    await runReportExport(reportId);
    await runReportExport(reportId); // redelivery is a no-op
    const status = await api().get(`/reports/${created.body.id}`).set(bearer(t.tokens.organizer));
    expect(status.body).toMatchObject({ status: 'DONE', row_count: 2 });
    const other = await tenant();
    expect((await api().get(`/reports/${created.body.id}?download=1`).set(bearer(other.tokens.organizer))).status).toBe(404);
    const dl = await api().get(`/reports/${created.body.id}?download=1`).set(bearer(t.tokens.organizer));
    expect(dl.status).toBe(200);
    expect(dl.headers['content-type']).toMatch(/text\/csv/);
    expect(dl.text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
    const files = fs.readdirSync(env.REPORT_STORAGE_PATH);
    expect(files.some((f) => f.startsWith(`rpt_${reportId}_`))).toBe(true);
    // Expired artifacts are removed and cannot be downloaded.
    await pool.query('UPDATE report_jobs SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE id = ?', [reportId]);
    await handlers['expire-reports']();
    expect((await api().get(`/reports/${created.body.id}?download=1`).set(bearer(t.tokens.organizer))).status).toBe(410);
    expect(fs.readdirSync(env.REPORT_STORAGE_PATH).some((f) => f.startsWith(`rpt_${reportId}_`))).toBe(false);
    fs.rmSync(path.resolve(env.REPORT_STORAGE_PATH), { recursive: true, force: true });
  });

  it('event cancellation fans out one notification per registrant plus an organizer alert', async () => {
    const t = await tenant();
    const u2 = await createUser();
    await registerVia(t.tokens.participant, t.evt);
    await registerVia(await tokenFor(u2), t.evt);
    await api().post(`/events/${t.evt}/cancel`).set(bearer(t.tokens.organizer)).send({ version: 1, reason: 'Storm warning' });
    const [[row]] = await pool.query("SELECT id, payload_json FROM outbox_events WHERE type = 'EVENT_CANCELLED'");
    await handlers.EVENT_CANCELLED({ outbox_id: row.id, ...row.payload_json });
    await handlers.EVENT_CANCELLED({ outbox_id: row.id, ...row.payload_json }); // duplicate delivery
    const [rows] = await pool.query("SELECT user_id, type FROM notifications ORDER BY user_id");
    expect(rows).toHaveLength(3);
    expect(rows.filter((r) => r.type === 'EVENT_CANCELLED')).toHaveLength(2);
    expect(sentMail).toHaveLength(3);
  });
});
