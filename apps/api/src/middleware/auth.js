import { verifyAccessToken } from '../services/token.service.js';
import { loadAuthContext } from '../services/authz.service.js';
import { unauthorized, forbidden } from './errors.js';

function bearer(req) {
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  return scheme === 'Bearer' && token ? token : null;
}

/**
 * Authenticates the access token, then loads the user's status and roles from the
 * database on every request. User id and roles are never taken from request JSON.
 */
export async function authenticate(req, _res, next) {
  const token = bearer(req);
  if (!token) return next(unauthorized());
  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    return next(unauthorized('Invalid or expired access token'));
  }
  try {
    const auth = await loadAuthContext(claims.sub, claims.sid);
    if (!auth) return next(unauthorized('Session is no longer valid'));
    req.auth = auth;
    next();
  } catch (err) {
    next(err); // infrastructure failure: logged 500, never disguised as an auth error
  }
}

/** Attaches req.auth when a valid token is present; anonymous otherwise. */
export async function optionalAuth(req, _res, next) {
  const token = bearer(req);
  if (!token) return next();
  let claims;
  try {
    claims = verifyAccessToken(token);
  } catch {
    return next(); // invalid token on a public route: treat as anonymous
  }
  try {
    req.auth = (await loadAuthContext(claims.sub, claims.sid)) || undefined;
    next();
  } catch (err) {
    next(err);
  }
}

/** Coarse role gate (any org). Object-level checks still happen in services. */
export const requireAnyRole =
  (...roles) =>
  (req, _res, next) => {
    if (!req.auth) return next(unauthorized());
    if (!req.auth.memberships.some((m) => roles.includes(m.role))) return next(forbidden());
    next();
  };
