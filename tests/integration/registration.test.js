import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, closePool, withTransaction } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { promoteWaitlist, expireDueOffers } from '../../apps/api/src/services/registration.service.js';
import { api, bearer, counter, createUser, resetDb, statusCounts, tenant, tokenFor, registerVia, createEvent } from './helpers.js';

describe('registration lifecycle', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await closeRedis();
    await closePool();
  });

  it('confirms a seat atomically with an active ticket, history and outbox event', async () => {
    const t = await tenant({ capacity: 2 });
    const res = await registerVia(t.tokens.participant, t.evt);
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ status: 'CONFIRMED', event_id: t.evt });
    const regId = Number(res.body.registration_id.slice(4));
    const [[ticket]] = await pool.query('SELECT status, token_hash FROM tickets WHERE registration_id = ?', [regId]);
    expect(ticket.status).toBe('ACTIVE');
    const [hist] = await pool.query('SELECT old_status, new_status FROM registration_history WHERE registration_id = ? ORDER BY id', [regId]);
    expect(hist.map((h) => h.new_status)).toEqual(['REQUESTED', 'CONFIRMED']);
    const [[outbox]] = await pool.query("SELECT COUNT(*) AS n FROM outbox_events WHERE type = 'REGISTRATION_CONFIRMED'");
    expect(outbox.n).toBe(1);
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 1, held_count: 0 });
  });

  it('returns 200 with the original outcome for idempotent replays and duplicate sign-ups', async () => {
    const t = await tenant();
    const first = await registerVia(t.tokens.participant, t.evt, 'idem-key-12345678');
    const replay = await registerVia(t.tokens.participant, t.evt, 'idem-key-12345678');
    const noKey = await registerVia(t.tokens.participant, t.evt);
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    expect(replay.body.registration_id).toBe(first.body.registration_id);
    expect(noKey.status).toBe(200);
    expect(await statusCounts(t.eventId)).toEqual({ CONFIRMED: 1 });
    expect((await counter(t.eventId)).confirmed_count).toBe(1);
  });

  it('enforces eligibility: domain, window and event state', async () => {
    const t = await tenant({ domain: 'campus.example' });
    const outsider = await registerVia(t.tokens.participant, t.evt);
    expect(outsider.status).toBe(403);
    expect(outsider.body.error.code).toBe('NOT_ELIGIBLE');

    const closedEvt = await createEvent({ orgId: t.orgId, ownerId: t.ids.organizer, registration_close_at: new Date(Date.now() - 1000), registration_open_at: new Date(Date.now() - 86400_000) });
    const closed = await registerVia(t.tokens.participant, `evt_${closedEvt}`);
    expect(closed.status).toBe(409);
    expect(closed.body.error.code).toBe('REGISTRATION_CLOSED');

    const draft = await createEvent({ orgId: t.orgId, ownerId: t.ids.organizer, status: 'DRAFT' });
    const d = await registerVia(t.tokens.participant, `evt_${draft}`);
    expect(d.status).toBe(409);
    expect(d.body.error.code).toBe('EVENT_NOT_OPEN');
    expect((await registerVia(t.tokens.participant, t.evt.replace('evt_', 'evt_x'))).status).toBe(422);
    expect((await api().post(`/events/${t.evt}/register`).set(bearer(t.tokens.participant)).send({ accept_terms: false })).status).toBe(422);
  });

  it('waitlists when full, offers the freed seat FIFO, and confirms on acceptance', async () => {
    const t = await tenant({ capacity: 1 });
    const second = await createUser();
    const third = await createUser();
    const tok2 = await tokenFor(second);
    const tok3 = await tokenFor(third);
    const a = await registerVia(t.tokens.participant, t.evt);
    const b = await registerVia(tok2, t.evt);
    const c = await registerVia(tok3, t.evt);
    expect([a.body.status, b.body.status, c.body.status]).toEqual(['CONFIRMED', 'WAITLISTED', 'WAITLISTED']);
    const noTicket = await api().get(`/registrations/${b.body.registration_id}/ticket`).set(bearer(tok2));
    expect(noTicket.status).toBe(404); // waitlisted registrations have no active ticket

    const cancel = await api().post(`/registrations/${a.body.registration_id}/cancel`).set(bearer(t.tokens.participant)).send({});
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('CANCELLED');
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 0, held_count: 0 });

    const { offers } = await promoteWaitlist(t.eventId);
    expect(offers).toHaveLength(1);
    expect(offers[0].user_id).toBe(second); // FIFO head
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 0, held_count: 1 });
    expect((await promoteWaitlist(t.eventId)).offers).toHaveLength(0); // retry-safe

    const wrongUser = await api().post(`/registrations/${b.body.registration_id}/accept`).set(bearer(tok3));
    expect(wrongUser.status).toBe(404);
    const accept = await api().post(`/registrations/${b.body.registration_id}/accept`).set(bearer(tok2));
    expect(accept.status).toBe(200);
    expect(accept.body.status).toBe('CONFIRMED');
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 1, held_count: 0 });
    const ticket = await api().get(`/registrations/${b.body.registration_id}/ticket`).set(bearer(tok2));
    expect(ticket.status).toBe(200);
    expect(ticket.body.ticket_token).toBeTruthy();
  });

  it('expires an unaccepted offer exactly once and promotes the next participant', async () => {
    const t = await tenant({ capacity: 1 });
    const users = [await createUser(), await createUser()];
    const toks = [await tokenFor(users[0]), await tokenFor(users[1])];
    const a = await registerVia(t.tokens.participant, t.evt);
    const b = await registerVia(toks[0], t.evt);
    await registerVia(toks[1], t.evt);
    await api().post(`/registrations/${a.body.registration_id}/cancel`).set(bearer(t.tokens.participant)).send({});
    await promoteWaitlist(t.eventId);
    const bId = Number(b.body.registration_id.slice(4));
    await pool.query('UPDATE waitlist_entries SET offer_expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 MINUTE WHERE registration_id = ?', [bId]);

    const results = await Promise.all([expireDueOffers(), expireDueOffers(), expireDueOffers()]);
    expect(results.reduce((s, r) => s + r.expired, 0)).toBe(1); // released once
    expect(await counter(t.eventId)).toMatchObject({ confirmed_count: 0, held_count: 0 });
    const late = await api().post(`/registrations/${b.body.registration_id}/accept`).set(bearer(toks[0]));
    expect(late.status).toBe(409);

    const { offers } = await promoteWaitlist(t.eventId);
    expect(offers.map((o) => o.user_id)).toEqual([users[1]]);
    expect(await statusCounts(t.eventId)).toEqual({ CANCELLED: 1, EXPIRED: 1, OFFERED: 1 });
  });

  it('respects the cancellation cutoff for participants and revokes the ticket', async () => {
    const t = await tenant();
    const soon = await createEvent({
      orgId: t.orgId,
      ownerId: t.ids.organizer,
      starts_at: new Date(Date.now() + 2 * 3600_000),
      ends_at: new Date(Date.now() + 4 * 3600_000),
      registration_close_at: new Date(Date.now() + 3600_000),
      cancellation_cutoff_hours: 24,
    });
    const reg = await registerVia(t.tokens.participant, `evt_${soon}`);
    const late = await api().post(`/registrations/${reg.body.registration_id}/cancel`).set(bearer(t.tokens.participant)).send({});
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('CANCELLATION_CUTOFF_PASSED');

    const ok = await registerVia(t.tokens.participant, t.evt);
    const token = (await api().get(`/registrations/${ok.body.registration_id}/ticket`).set(bearer(t.tokens.participant))).body.ticket_token;
    await api().post(`/registrations/${ok.body.registration_id}/cancel`).set(bearer(t.tokens.participant)).send({});
    const [[ticket]] = await pool.query('SELECT status, revoked_at FROM tickets WHERE registration_id = ?', [Number(ok.body.registration_id.slice(4))]);
    expect(ticket.status).toBe('REVOKED');
    expect(ticket.revoked_at).not.toBeNull();
    const scan = await api().post(`/events/${t.evt}/checkins`).set(bearer(t.tokens.staff)).send({ ticket_token: token });
    expect(scan.status).toBe(409);
    expect(scan.body.error.code).toBe('TICKET_REVOKED');
    expect((await counter(t.eventId)).confirmed_count).toBe(0);
  });

  it('rolls back every statement when a transaction fails part-way', async () => {
    const t = await tenant();
    await expect(
      withTransaction(async (conn) => {
        await conn.execute("INSERT INTO registrations (event_id, user_id, status) VALUES (?, ?, 'CONFIRMED')", [t.eventId, t.ids.participant]);
        await conn.execute('UPDATE capacity_counters SET confirmed_count = confirmed_count + 1 WHERE event_id = ?', [t.eventId]);
        throw new Error('simulated failure after partial writes');
      }),
    ).rejects.toThrow('simulated failure');
    expect(await statusCounts(t.eventId)).toEqual({});
    expect((await counter(t.eventId)).confirmed_count).toBe(0);
  });

  it('rejects stale event edits with 409 and protects committed capacity', async () => {
    const t = await tenant({ capacity: 3 });
    await registerVia(t.tokens.participant, t.evt);
    const ok = await api().patch(`/events/${t.evt}`).set(bearer(t.tokens.organizer)).send({ version: 1, title: 'Renamed event' });
    expect(ok.status).toBe(200);
    expect(ok.body.version).toBe(2);
    const stale = await api().patch(`/events/${t.evt}`).set(bearer(t.tokens.organizer)).send({ version: 1, title: 'Lost update' });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('VERSION_CONFLICT');
    const tooSmall = await api().patch(`/events/${t.evt}`).set(bearer(t.tokens.organizer)).send({ version: 2, capacity: 0 });
    expect(tooSmall.status).toBe(422);
    const belowCommitted = await createUser();
    await registerVia(await tokenFor(belowCommitted), t.evt);
    const shrink = await api().patch(`/events/${t.evt}`).set(bearer(t.tokens.organizer)).send({ version: 2, capacity: 1 });
    expect(shrink.status).toBe(409);
    expect(shrink.body.error.code).toBe('CAPACITY_BELOW_COMMITTED');
  });

  it('runs the event lifecycle: draft -> published -> closed -> completed -> archived, and cancellation', async () => {
    const t = await tenant();
    const now = Date.now();
    const create = await api()
      .post('/events')
      .set(bearer(t.tokens.organizer))
      .send({
        org_id: `org_${t.orgId}`,
        title: 'Lifecycle test',
        category: 'SEMINAR',
        starts_at: new Date(now + 5 * 86400_000).toISOString(),
        ends_at: new Date(now + 5 * 86400_000 + 3600_000).toISOString(),
        registration_open_at: new Date(now - 1000).toISOString(),
        registration_close_at: new Date(now + 4 * 86400_000).toISOString(),
        capacity: 20,
      });
    expect(create.status).toBe(201);
    expect(create.body.status).toBe('DRAFT');
    const id = create.body.id;
    const publish = await api().post(`/events/${id}/publish`).set(bearer(t.tokens.organizer)).send({ version: 1 });
    expect(publish.status).toBe(200);
    expect(publish.body.status).toBe('PUBLISHED');
    expect((await api().post(`/events/${id}/archive`).set(bearer(t.tokens.organizer)).send({ version: 2 })).status).toBe(409);
    const closed = await api().post(`/events/${id}/close`).set(bearer(t.tokens.organizer)).send({ version: 2 });
    expect(closed.body.status).toBe('CLOSED');
    const notStarted = await api().post(`/events/${id}/complete`).set(bearer(t.tokens.organizer)).send({ version: 3 });
    expect(notStarted.status).toBe(409);

    const reg = await registerVia(t.tokens.participant, t.evt);
    const cancel = await api().post(`/events/${t.evt}/cancel`).set(bearer(t.tokens.organizer)).send({ version: 1, reason: 'Venue unavailable' });
    expect(cancel.status).toBe(200);
    expect(cancel.body.status).toBe('CANCELLED');
    const [[ticket]] = await pool.query('SELECT status FROM tickets WHERE registration_id = ?', [Number(reg.body.registration_id.slice(4))]);
    expect(ticket.status).toBe('REVOKED');
    const [[audit]] = await pool.query("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'EVENT_CANCELLED'");
    expect(audit.n).toBe(1);
  });
});
