import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { api, bearer, createUser, resetDb, tenant, tokenFor, registerVia, ticketTokenFor, createEvent } from './helpers.js';

describe('authorization and threat cases (blueprint 10)', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await closeRedis();
    await closePool();
  });

  it('blocks cross-organization access by ID guessing', async () => {
    const a = await tenant();
    const b = await tenant();
    const asB = bearer(b.tokens.organizer);
    expect((await api().patch(`/events/${a.evt}`).set(asB).send({ version: 1, title: 'Hijacked' })).status).toBe(404);
    expect((await api().post(`/events/${a.evt}/publish`).set(asB).send({ version: 1 })).status).toBe(404);
    expect((await api().post(`/events/${a.evt}/cancel`).set(asB).send({ version: 1, reason: 'malicious' })).status).toBe(404);
    expect((await api().get(`/events/${a.evt}/analytics`).set(asB)).status).toBe(404);
    expect((await api().get(`/events/${a.evt}/registrations`).set(asB)).status).toBe(404);
    expect((await api().post('/reports').set(asB).send({ event_id: a.evt, type: 'REGISTRATIONS_CSV' })).status).toBe(404);
    // Creating an event in another organization is forbidden.
    const now = Date.now();
    const foreign = await api().post('/events').set(asB).send({
      org_id: `org_${a.orgId}`, title: 'Foreign', category: 'MEETUP', capacity: 5,
      starts_at: new Date(now + 9e8).toISOString(), ends_at: new Date(now + 9.1e8).toISOString(),
      registration_open_at: new Date(now).toISOString(), registration_close_at: new Date(now + 8e8).toISOString(),
    });
    expect(foreign.status).toBe(403);
    const [[{ title }]] = await pool.query('SELECT title FROM events WHERE id = ?', [a.eventId]);
    expect(title).toBe('Test Event');
  });

  it('a participant cannot fetch or act on another participant\u2019s registration', async () => {
    const t = await tenant();
    const other = await tokenFor(await createUser());
    const reg = await registerVia(t.tokens.participant, t.evt);
    expect((await api().get(`/registrations/${reg.body.registration_id}/ticket`).set(bearer(other))).status).toBe(404);
    expect((await api().post(`/registrations/${reg.body.registration_id}/cancel`).set(bearer(other)).send({})).status).toBe(404);
    expect((await api().get(`/registrations/${reg.body.registration_id}/history`).set(bearer(other))).status).toBe(404);
    // Staff get metadata but never the credential itself.
    const staffView = await api().get(`/registrations/${reg.body.registration_id}/ticket`).set(bearer(t.tokens.staff));
    expect(staffView.status).toBe(200);
    expect(staffView.body.ticket_token).toBeNull();
  });

  it('only assigned staff or event managers can check in', async () => {
    const t = await tenant();
    const otherOrg = await tenant();
    const unassignedStaff = await createUser({ roles: [{ orgId: t.orgId, role: 'STAFF' }] });
    const reg = await registerVia(t.tokens.participant, t.evt);
    const token = await ticketTokenFor(t.tokens.participant, reg.body.registration_id);
    const attempt = (tok) => api().post(`/events/${t.evt}/checkins`).set(bearer(tok)).send({ ticket_token: token });
    expect((await attempt(t.tokens.participant)).status).toBe(404);
    expect((await attempt(await tokenFor(unassignedStaff))).status).toBe(404);
    expect((await attempt(otherOrg.tokens.staff)).status).toBe(404);
    expect((await attempt(t.tokens.staff)).status).toBe(201);
  });

  it('rejects forged tickets, tickets for another event, and replays', async () => {
    const t = await tenant();
    const otherEvent = await createEvent({ orgId: t.orgId, ownerId: t.ids.organizer });
    await pool.query('INSERT INTO event_staff (event_id, user_id) VALUES (?, ?)', [otherEvent, t.ids.staff]);
    const reg = await registerVia(t.tokens.participant, t.evt);
    const token = await ticketTokenFor(t.tokens.participant, reg.body.registration_id);
    const scan = (evt, body) => api().post(`/events/${evt}/checkins`).set(bearer(t.tokens.staff)).send(body);

    const forged = await scan(t.evt, { ticket_token: `${token.slice(0, -4)}AAAA` });
    expect(forged.status).toBe(404);
    expect(forged.body.error.code).toBe('TICKET_INVALID');
    expect((await scan(`evt_${otherEvent}`, { ticket_token: token })).status).toBe(404);
    const first = await scan(t.evt, { ticket_token: token });
    const replay = await scan(t.evt, { ticket_token: token });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.body.status).toBe('ALREADY_CHECKED_IN');
    expect(replay.body.checkin_id).toBe(first.body.checkin_id);
    // Raw tokens are never stored.
    const [[row]] = await pool.query('SELECT token_hash FROM tickets');
    expect(row.token_hash).not.toBe(token);
    expect(row.token_hash).toHaveLength(64);
  });

  it('requires a reason for manual exception check-ins and audits them', async () => {
    const t = await tenant();
    const reg = await registerVia(t.tokens.participant, t.evt);
    const noReason = await api().post(`/events/${t.evt}/checkins`).set(bearer(t.tokens.staff)).send({ registration_id: reg.body.registration_id });
    expect(noReason.status).toBe(422);
    const ok = await api()
      .post(`/events/${t.evt}/checkins`)
      .set(bearer(t.tokens.staff))
      .send({ registration_id: reg.body.registration_id, exception_reason: 'QR damaged, ID verified' });
    expect(ok.status).toBe(201);
    expect(ok.body.method).toBe('MANUAL');
    const [[audit]] = await pool.query("SELECT metadata_json FROM audit_logs WHERE action = 'CHECKIN_MANUAL_EXCEPTION'");
    expect(audit.metadata_json.reason_text).toBe('[REDACTED]'); // personal text is redacted
  });

  it('privileged admin endpoints are denied to non-admins', async () => {
    const t = await tenant();
    for (const tok of [t.tokens.participant, t.tokens.organizer, t.tokens.staff]) {
      expect((await api().get('/admin/users').set(bearer(tok))).status).toBe(403);
      expect((await api().get('/admin/audit-logs').set(bearer(tok))).status).toBe(403);
    }
    const users = await api().get('/admin/users').set(bearer(t.tokens.admin));
    expect(users.status).toBe(200);
    expect(JSON.stringify(users.body)).not.toMatch(/password|hash/i);
    const other = await tenant();
    const grant = await api().post(`/admin/users/usr_${t.ids.participant}/memberships`).set(bearer(t.tokens.admin)).send({ org_id: `org_${other.orgId}`, role: 'ADMIN' });
    expect(grant.status).toBe(403);
  });

  it('treats SQL injection attempts as data', async () => {
    const t = await tenant();
    const payloads = ["' OR 1=1 --", "x'); DROP TABLE users; --", '%" UNION SELECT password_hash FROM users --'];
    for (const q of payloads) {
      const res = await api().get('/events').query({ q });
      expect(res.status).toBe(200);
      expect(res.body.items).toEqual([]);
      const regs = await api().get(`/events/${t.evt}/registrations`).query({ q }).set(bearer(t.tokens.organizer));
      expect(regs.status).toBe(200);
    }
    const [[{ n }]] = await pool.query('SELECT COUNT(*) AS n FROM users');
    expect(n).toBeGreaterThan(0);
    expect((await api().get('/events/1 OR 1=1')).status).toBe(422);
  });

  it('rejects oversized payloads and keeps unsafe HTML inert', async () => {
    const t = await tenant();
    const huge = await api().post('/auth/login').send({ email: 'a@b.co', password: 'x'.repeat(40_000) });
    expect(huge.status).toBe(413);
    const html = '<img src=x onerror=alert(1)><script>alert(1)</script>';
    const res = await api().patch(`/events/${t.evt}`).set(bearer(t.tokens.organizer)).send({ version: 1, description: html });
    expect(res.status).toBe(200);
    const pub = await api().get(`/events/${t.evt}`);
    expect(pub.headers['content-type']).toMatch(/application\/json/);
    expect(pub.headers['content-security-policy']).toContain("default-src 'none'");
    expect(pub.body.description).toBe(html); // stored as text; the React client renders it escaped
  });

  it('does not leak SQL errors or stack traces', async () => {
    const res = await api().get('/events').query({ cursor: 'not-base64-json' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/sql|stack|at \w+ \(/i);
  });

  it('keeps the audit log append-only at the database level', async () => {
    await pool.query("INSERT INTO audit_logs (action, resource_type) VALUES ('TEST', 'test')");
    await expect(pool.query("UPDATE audit_logs SET action = 'TAMPERED'")).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM audit_logs')).rejects.toThrow(/append-only/);
  });
});
