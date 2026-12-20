# 0003 Short-lived bearer access tokens + rotating HttpOnly refresh cookie

**Context.** The SPA (Vercel) and API (container host) may be on different origins. Sessions must be revocable, and stolen refresh tokens should be detectable.

**Decision.** Login returns a 15-minute HS256 JWT access token (claims: user id `sub`, session id `sid`) kept in memory by the SPA. The refresh token is random, stored server-side only as a SHA-256 hash in `refresh_sessions`, and sent as an `HttpOnly` cookie scoped to `/auth` (`Secure` and `SameSite` configured per environment). Every refresh rotates it; presenting an already-rotated token revokes the whole family (reuse detection). Cookie-authenticated mutations (`/auth/refresh`, `/auth/logout`) need a double-submit CSRF token. Every API request reloads the user's status and memberships, so disabling a user or revoking a session takes effect immediately.

**Consequences.** XSS cannot read the refresh token. A stolen access token is useful for at most 15 minutes and stops working on logout. One extra indexed lookup per request is the price of immediate revocation.
