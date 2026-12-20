import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { refreshDailyMetrics } from '../../apps/api/src/repositories/analytics.repository.js';
import { promoteWaitlist } from '../../apps/api/src/services/registration.service.js';
import { api, bearer, createUser, resetDb, tenant, tokenFor, registerVia, ticketTokenFor } from './helpers.js';

// KPI definitions checked against a controlled fixture (blueprint 14).
describe('analytics KPIs', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await closeRedis();
    await closePool();
  });

  it('computes every KPI exactly for a known fixture', async () => {
    const t = await tenant({ capacity: 4 });
    const users = [];
    for (let i = 0; i < 6; i += 1) {
      const id = await createUser();
      users.push({ id, token: await tokenFor(id) });
    }
    const regs = [];
    for (const u of users) regs.push((await registerVia(u.token, t.evt)).body); // 4 confirmed, 2 waitlisted
    await api().post(`/registrations/${regs[0].registration_id}/cancel`).set(bearer(users[0].token)).send({}); // 1 cancelled
    await promoteWaitlist(t.eventId);
    await api().post(`/registrations/${regs[4].registration_id}/accept`).set(bearer(users[4].token)); // waitlist -> confirmed
    for (const i of [1, 2]) {
      const token = await ticketTokenFor(users[i].token, regs[i].registration_id);
      await api().post(`/events/${t.evt}/checkins`).set(bearer(t.tokens.staff)).send({ ticket_token: token });
    }
    const res = await api().get(`/events/${t.evt}/analytics`).set(bearer(t.tokens.organizer));
    expect(res.status).toBe(200);
    const a = res.body;
    // registrations 6; cancelled 1; confirmed active: regs 3,4 => 2; checked in 2; waitlisted 1 remaining.
    expect(a.counts).toMatchObject({ registrations: 6, cancelled: 1, confirmed: 2, checked_in: 2, waitlisted: 1 });
    expect(a.kpis.attendance_rate).toBeCloseTo(2 / 4);
    expect(a.kpis.no_show_rate).toBeCloseTo(2 / 4);
    expect(a.kpis.capacity_utilization).toBeCloseTo(2 / 4);
    expect(a.kpis.cancellation_rate).toBeCloseTo(1 / 6);
    expect(a.kpis.waitlist_conversion).toBeCloseTo(1 / 2);
    expect(a.occupancy).toMatchObject({ confirmed: 4, held: 0, seats_left: 0 });
    expect(a.funnel.map((f) => f.count)).toEqual([6, 5, 2]);
  });

  it('fills missing calendar days before the 7-day rolling window', async () => {
    const t = await tenant({ capacity: 50 });
    const day = (n) => new Date(Date.UTC(2026, 11, 1 + n, 12));
    const users = [];
    for (let i = 0; i < 4; i += 1) users.push(await createUser());
    // Registrations on Dec 1, Dec 1, Dec 4 and Dec 10 (gaps between).
    const dates = [day(0), day(0), day(3), day(9)];
    for (let i = 0; i < 4; i += 1) {
      await pool.query("INSERT INTO registrations (event_id, user_id, status, created_at) VALUES (?, ?, 'CONFIRMED', ?)", [t.eventId, users[i], dates[i]]);
    }
    await pool.query('UPDATE events SET registration_open_at = ? WHERE id = ?', [day(0), t.eventId]);
    const res = await api().get(`/events/${t.evt}/analytics`).set(bearer(t.tokens.organizer));
    const daily = res.body.daily;
    const byDate = Object.fromEntries(daily.map((d) => [d.metric_date, d]));
    expect(byDate['2026-12-02'].registrations).toBe(0); // gap filled with zero
    expect(byDate['2026-12-04'].registrations_7d).toBe(3);
    expect(byDate['2026-12-08'].registrations_7d).toBe(1); // Dec 2..8 window excludes Dec 1
    expect(byDate['2026-12-10'].registrations_7d).toBe(2);
    expect(byDate['2026-12-10'].registrations_cumulative).toBe(4);

    await refreshDailyMetrics(pool, t.eventId);
    await refreshDailyMetrics(pool, t.eventId); // idempotent
    const [rows] = await pool.query('SELECT metric_date, registrations FROM event_daily_metrics WHERE event_id = ? ORDER BY metric_date', [t.eventId]);
    expect(rows.map((r) => Number(r.registrations))).toEqual([2, 1, 1]);
  });

  it('serves stored forecasts with model metadata and 404 when none exist', async () => {
    const t = await tenant();
    expect((await api().get(`/events/${t.evt}/forecast`).set(bearer(t.tokens.organizer))).status).toBe(404);
    const [m] = await pool.query(
      `INSERT INTO model_registry (model_name, version, training_cutoff, artifact_path, metrics_json)
       VALUES ('ridge', 'demo-v1', UTC_TIMESTAMP(), 'analytics/models/ridge.joblib', JSON_OBJECT('test_mae', 4.2, 'baseline_mae', 6.1, 'test_events', 30, 'interval_method', 'split-conformal 80%'))`,
    );
    await pool.query(
      "INSERT INTO attendance_forecasts (event_id, as_of, model_id, predicted_count, lower_bound, upper_bound) VALUES (?, UTC_TIMESTAMP(), ?, 7, 5, 9)",
      [t.eventId, m.insertId],
    );
    const res = await api().get(`/events/${t.evt}/forecast`).set(bearer(t.tokens.organizer));
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ predicted_attendance: 7, interval: [5, 9], model_version: 'ridge-demo-v1', data_source: 'synthetic' });
    expect((await api().get(`/events/${t.evt}/forecast`).set(bearer(t.tokens.participant))).status).toBe(404);
  });
});
