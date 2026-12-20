import { encodeId } from '@eventflow/shared';
import { env } from '../config/env.js';
import * as authService from '../services/auth.service.js';
import { CSRF_COOKIE, REFRESH_COOKIE } from '../middleware/security.js';
import { serializeMembership } from './serializers.js';

const cookieBase = () => ({
  secure: env.COOKIE_SECURE,
  sameSite: env.COOKIE_SAMESITE,
  path: '/auth',
});

function setSessionCookies(res, { refreshToken, csrfToken }) {
  const maxAge = env.REFRESH_TOKEN_TTL_DAYS * 86400_000;
  res.cookie(REFRESH_COOKIE, refreshToken, { ...cookieBase(), httpOnly: true, maxAge });
  res.cookie(CSRF_COOKIE, csrfToken, { ...cookieBase(), httpOnly: false, maxAge });
}

function clearSessionCookies(res) {
  res.clearCookie(REFRESH_COOKIE, { ...cookieBase(), httpOnly: true });
  res.clearCookie(CSRF_COOKIE, { ...cookieBase() });
}

const sessionBody = (s) => ({
  access_token: s.accessToken,
  token_type: 'Bearer',
  expires_in: env.ACCESS_TOKEN_TTL_SECONDS,
  csrf_token: s.csrfToken,
});

export async function register(req, res) {
  const s = await authService.registerAccount(req.body, { requestId: req.id });
  setSessionCookies(res, s);
  res.status(201).json({
    user: { id: encodeId('user', s.user.id), email: s.user.email, display_name: s.user.display_name },
    ...sessionBody(s),
  });
}

export async function login(req, res) {
  const s = await authService.login(req.body, { requestId: req.id });
  setSessionCookies(res, s);
  res.status(200).json({
    user: { id: encodeId('user', s.user.id), email: s.user.email, display_name: s.user.display_name },
    ...sessionBody(s),
  });
}

export async function refresh(req, res) {
  try {
    const s = await authService.refresh(req.cookies?.[REFRESH_COOKIE], { requestId: req.id });
    setSessionCookies(res, s);
    res.status(200).json(sessionBody(s));
  } catch (err) {
    clearSessionCookies(res);
    throw err;
  }
}

export async function logout(req, res) {
  await authService.logout(req.cookies?.[REFRESH_COOKIE], { requestId: req.id });
  clearSessionCookies(res);
  res.status(204).end();
}

export function me(req, res) {
  const a = req.auth;
  res.json({
    user: { id: encodeId('user', a.userId), email: a.email, display_name: a.displayName },
    memberships: a.memberships.map(serializeMembership),
    roles: ['PARTICIPANT', ...new Set(a.memberships.map((m) => m.role))],
  });
}
