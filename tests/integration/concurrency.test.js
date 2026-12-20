import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { promoteWaitlist } from '../../apps/api/src/services/registration.service.js';
import { api, bearer, counter, createUser, percentile, resetDb, statusCounts, tenant, tokenFor, registerVia, ticketTokenFor } from './helpers.js';

// Blueprint 11: 200 distinct eligible requests against a 100-seat event.
describe('concurrency invariants', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await closeRedis();
    await closePool();
  });

  it('200 concurrent registrations for 100 seats -> exactly 100 confirmed, 100 waitlisted', async () => {
    const t = await tenant({ capacity: 100 });
    const tokens = [];
    for (let i = 0; i < 200; i += 1) tokens.push(await tokenFor(await createUser()));

    const latencies = [];
    const responses = await Promise.all(
      tokens.map(async (tok, i) => {
        const start = performance.now();
        const res = await registerVia(tok, t.evt, `load-key-${i}-abcdef`);
        latencies.push(performance.now() - start);
        return res;
      }),
    );
    const byStatus = responses.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
    expect(byStatus).toEqual({ 201: 200 });
    expect(await statusCounts(t.eventId)).toEqual({ CONFIRMED: 100, WAITLISTED: 100 });
    expect(await counter(t.eventId)).toMatchObject({ capacity: 100, confirmed_count: 100, held_count: 0 });
    const [[{ tickets }]] = await pool.query(
      'SELECT COUNT(*) AS tickets FROM tickets t JOIN registrations r ON r.id = t.registration_id WHERE r.event_id = ?',
      [t.eventId],
    );
    expect(tickets).toBe(100);
    const [[{ queued }]] = await pool.query("SELECT COUNT(*) AS queued FROM waitlist_entries WHERE event_id = ? AND status = 'WAITING'", [t.eventId]);
    expect(queued).toBe(100);
    console.info(
      `[concurrency] 200 registrations: p50=${percentile(latencies, 50).toFixed(0)}ms p95=${percentile(latencies, 95).toFixed(0)}ms errors=0`,
    );
  });

  it('the same user firing 25 parallel registrations gets one registration', async () => {
    const t = await tenant({ capacity: 5 });
    const results = await Promise.all(Array.from({ length: 25 }, () => registerVia(t.tokens.participant, t.evt)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 200)).toHaveLength(24);
    expect(new Set(results.map((r) => r.body.registration_id)).size).toBe(1);
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 1 });
  });

  it('50 simultaneous scans of one ticket record exactly one check-in', async () => {
    const t = await tenant();
    const reg = await registerVia(t.tokens.participant, t.evt);
    const token = await ticketTokenFor(t.tokens.participant, reg.body.registration_id);
    const scans = await Promise.all(
      Array.from({ length: 50 }, () => api().post(`/events/${t.evt}/checkins`).set(bearer(t.tokens.staff)).send({ ticket_token: token })),
    );
    expect(scans.filter((s) => s.status === 201)).toHaveLength(1);
    expect(scans.filter((s) => s.status === 200 && s.body.status === 'ALREADY_CHECKED_IN')).toHaveLength(49);
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM checkins');
    expect(n).toBe(1);
    expect(await statusCounts(t.eventId)).toEqual({ CHECKED_IN: 1 });
  });

  it('concurrent cancellations and promotions keep counters consistent', async () => {
    const t = await tenant({ capacity: 40 });
    const users = [];
    for (let i = 0; i < 80; i += 1) {
      const id = await createUser();
      users.push({ id, token: await tokenFor(id) });
    }
    const regs = [];
    for (const u of users) regs.push({ ...u, reg: (await registerVia(u.token, t.evt)).body });
    const confirmed = regs.filter((r) => r.reg.status === 'CONFIRMED').slice(0, 25);
    await Promise.all([
      ...confirmed.map((r) => api().post(`/registrations/${r.reg.registration_id}/cancel`).set(bearer(r.token)).send({})),
      // A cancel retried twice must release the seat only once.
      ...confirmed.slice(0, 10).map((r) => api().post(`/registrations/${r.reg.registration_id}/cancel`).set(bearer(r.token)).send({})),
      promoteWaitlist(t.eventId),
      promoteWaitlist(t.eventId),
    ]);
    await Promise.all([promoteWaitlist(t.eventId), promoteWaitlist(t.eventId)]);
    const c = await counter(t.eventId);
    const s = await statusCounts(t.eventId);
    expect(s.CANCELLED).toBe(25);
    expect(c.confirmed_count).toBe(s.CONFIRMED || 0);
    expect(c.held_count).toBe(s.OFFERED || 0);
    // 80 sign-ups: 40 confirmed + 40 waitlisted; 25 cancellations free 25 seats that are
    // re-offered FIFO, so seats are full again and never overbooked.
    expect(s).toEqual({ CONFIRMED: 15, CANCELLED: 25, OFFERED: 25, WAITLISTED: 15 });
    expect(c.confirmed_count + c.held_count).toBe(40);
    const [[{ waiting }]] = await pool.query("SELECT COUNT(*) AS waiting FROM waitlist_entries WHERE event_id = ? AND status = 'WAITING'", [t.eventId]);
    expect(waiting).toBe(s.WAITLISTED || 0);
  });
});
