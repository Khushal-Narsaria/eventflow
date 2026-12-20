import { createHash, createHmac, randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

/** Cryptographically random opaque token (base64url, 256 bits). */
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

export function signAccessToken({ userId, sessionId }) {
  return jwt.sign({ sid: sessionId }, env.JWT_ACCESS_SECRET, {
    subject: String(userId),
    expiresIn: env.ACCESS_TOKEN_TTL_SECONDS,
    algorithm: 'HS256',
    issuer: 'eventflow-api',
    audience: 'eventflow-web',
  });
}

export function verifyAccessToken(token) {
  const claims = jwt.verify(token, env.JWT_ACCESS_SECRET, {
    algorithms: ['HS256'],
    issuer: 'eventflow-api',
    audience: 'eventflow-web',
  });
  return { sub: Number(claims.sub), sid: Number(claims.sid) };
}

/**
 * QR ticket credentials. The token is HMAC(TICKET_SECRET, random salt): opaque, contains no
 * PII, and is reproducible only by the server so the owner can re-display it. The database
 * stores the random salt and SHA-256(token) for lookup; never the token itself.
 */
export function newTicketCredential() {
  const tokenSalt = randomBytes(32).toString('hex');
  const token = deriveTicketToken(tokenSalt);
  return { token, tokenSalt, tokenHash: sha256(token) };
}

export function deriveTicketToken(tokenSalt) {
  return createHmac('sha256', env.TICKET_SECRET).update(tokenSalt).digest('base64url');
}

export const hashTicketToken = (token) => sha256(token);
