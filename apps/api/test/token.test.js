import { describe, expect, it } from 'vitest';
import jwt from 'jsonwebtoken';
import {
  deriveTicketToken, hashTicketToken, newTicketCredential, randomToken, signAccessToken, verifyAccessToken,
} from '../src/services/token.service.js';

describe('access tokens', () => {
  it('round-trips subject and session id', () => {
    expect(verifyAccessToken(signAccessToken({ userId: 7, sessionId: 9 }))).toEqual({ sub: 7, sid: 9 });
  });
  it('rejects tampered, foreign-secret and alg=none tokens', () => {
    const t = signAccessToken({ userId: 7, sessionId: 9 });
    expect(() => verifyAccessToken(`${t.slice(0, -2)}xx`)).toThrow();
    expect(() => verifyAccessToken(jwt.sign({ sid: 1 }, 'another-secret-0123456789abcdef', { subject: '1' }))).toThrow();
    const none = jwt.sign({ sid: 1, sub: '1', iss: 'eventflow-api', aud: 'eventflow-web' }, null, { algorithm: 'none' });
    expect(() => verifyAccessToken(none)).toThrow();
  });
});

describe('ticket credentials', () => {
  it('stores only a salt and hash; the token is reproducible by the server only', () => {
    const c = newTicketCredential();
    expect(c.token).not.toContain(c.tokenSalt);
    expect(deriveTicketToken(c.tokenSalt)).toBe(c.token);
    expect(hashTicketToken(c.token)).toBe(c.tokenHash);
    expect(c.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(newTicketCredential().token).not.toBe(c.token);
  });
  it('generates high-entropy random tokens', () => {
    const t = randomToken();
    expect(t).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(randomToken()).not.toBe(t);
  });
});
