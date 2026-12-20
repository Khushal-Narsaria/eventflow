import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import { pool, closePool } from '../../apps/api/src/config/db.js';
import { closeRedis } from '../../apps/api/src/config/redis.js';
import { api, bearer, createUser, resetDb, tokenFor, PASSWORD } from './helpers.js';

const cookieValue = (res, name) => {
  const raw = (res.headers['set-cookie'] || []).find((c) => c.startsWith(`${name}=`));
  return raw ? raw.split(';')[0].slice(name.length + 1) : null;
};

async function login(email, password = PASSWORD) {
  return api().post('/auth/login').send({ email, password });
}

describe('authentication & sessions', () => {
  beforeEach(resetDb);
  afterAll(async () => {
    await closeRedis();
    await closePool();
  });

  it('creates a participant account and never returns the password hash', async () => {
    const res = await api().post('/auth/register').send({ email: 'New.User@Test.Example', password: 'long-enough-pw', display_name: 'New User' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('new.user@test.example');
    expect(res.body.access_token).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toContain('password');
    const [[row]] = await pool.query('SELECT password_hash FROM users WHERE email = ?', ['new.user@test.example']);
    expect(row.password_hash).toMatch(/^\$2[aby]\$/); // bcrypt, not reversible
    const dup = await api().post('/auth/register').send({ email: 'new.user@test.example', password: 'long-enough-pw', display_name: 'Again' });
    expect(dup.status).toBe(409);
  });

  it('validates input with 422 and rejects malformed JSON with 400', async () => {
    const weak = await api().post('/auth/register').send({ email: 'x@test.example', password: 'short', display_name: 'X' });
    expect(weak.status).toBe(422);
    expect(weak.body.error.code).toBe('VALIDATION_FAILED');
    const bad = await api().post('/auth/login').set('Content-Type', 'application/json').send('{"email": ');
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('MALFORMED_JSON');
  });

  it('rejects wrong passwords and disabled accounts', async () => {
    await createUser({ email: 'a@test.example' });
    await createUser({ email: 'off@test.example', status: 'DISABLED' });
    expect((await login('a@test.example', 'wrong-password')).status).toBe(401);
    expect((await login('nobody@test.example')).status).toBe(401);
    expect((await login('off@test.example')).status).toBe(403);
  });

  it('sets an HttpOnly refresh cookie, rotates it with CSRF, and detects reuse', async () => {
    await createUser({ email: 'r@test.example' });
    const res = await login('r@test.example');
    expect(res.status).toBe(200);
    const setCookie = res.headers['set-cookie'].join(';');
    expect(setCookie).toMatch(/ef_refresh=[^;]+;.*HttpOnly/);
    const refresh1 = cookieValue(res, 'ef_refresh');
    const csrf = res.body.csrf_token;
    const [[stored]] = await pool.query('SELECT token_hash FROM refresh_sessions ORDER BY id DESC LIMIT 1');
    expect(stored.token_hash).not.toBe(refresh1); // only the hash is stored

    const noCsrf = await api().post('/auth/refresh').set('Cookie', [`ef_refresh=${refresh1}`, `ef_csrf=${csrf}`]);
    expect(noCsrf.status).toBe(403);

    const rotated = await api().post('/auth/refresh').set('Cookie', [`ef_refresh=${refresh1}`, `ef_csrf=${csrf}`]).set('X-CSRF-Token', csrf);
    expect(rotated.status).toBe(200);
    const refresh2 = cookieValue(rotated, 'ef_refresh');
    expect(refresh2).not.toBe(refresh1);

    // Replaying the old token revokes the whole family, including the new token.
    const reuse = await api().post('/auth/refresh').set('Cookie', [`ef_refresh=${refresh1}`, `ef_csrf=${csrf}`]).set('X-CSRF-Token', csrf);
    expect(reuse.status).toBe(401);
    expect(reuse.body.error.code).toBe('REFRESH_REUSED');
    const csrf2 = rotated.body.csrf_token;
    const after = await api().post('/auth/refresh').set('Cookie', [`ef_refresh=${refresh2}`, `ef_csrf=${csrf2}`]).set('X-CSRF-Token', csrf2);
    expect(after.status).toBe(401);
    // Access tokens of the revoked family stop working too.
    const me = await api().get('/auth/me').set(bearer(rotated.body.access_token));
    expect(me.status).toBe(401);
  });

  it('logout revokes the session and its access token', async () => {
    await createUser({ email: 'l@test.example' });
    const res = await login('l@test.example');
    const csrf = res.body.csrf_token;
    const cookies = [`ef_refresh=${cookieValue(res, 'ef_refresh')}`, `ef_csrf=${csrf}`];
    expect((await api().get('/auth/me').set(bearer(res.body.access_token))).status).toBe(200);
    expect((await api().post('/auth/logout').set('Cookie', cookies).set('X-CSRF-Token', csrf)).status).toBe(204);
    expect((await api().get('/auth/me').set(bearer(res.body.access_token))).status).toBe(401);
  });

  it('rejects expired, forged and missing access tokens', async () => {
    const userId = await createUser();
    const valid = await tokenFor(userId);
    const { sid } = jwt.decode(valid);
    const expired = jwt.sign({ sid, exp: Math.floor(Date.now() / 1000) - 10 }, process.env.JWT_ACCESS_SECRET, {
      subject: String(userId),
      issuer: 'eventflow-api',
      audience: 'eventflow-web',
    });
    const forged = jwt.sign({ sid }, 'not-the-server-secret-0123456789abcdef', { subject: String(userId), issuer: 'eventflow-api', audience: 'eventflow-web' });
    expect((await api().get('/auth/me').set(bearer(valid))).status).toBe(200);
    expect((await api().get('/auth/me').set(bearer(expired))).status).toBe(401);
    expect((await api().get('/auth/me').set(bearer(forged))).status).toBe(401);
    expect((await api().get('/auth/me')).status).toBe(401);
  });

  it('rate limits repeated login attempts with 429 and Retry-After', async () => {
    await createUser({ email: 'rl@test.example' });
    const statuses = [];
    for (let i = 0; i < 12; i += 1) statuses.push((await login('rl@test.example', 'wrong-password')).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    const limited = await login('rl@test.example', 'wrong-password');
    expect(limited.status).toBe(429);
    expect(limited.headers['retry-after']).toBeDefined();
    expect(limited.body.error.code).toBe('RATE_LIMITED');
  });
});
