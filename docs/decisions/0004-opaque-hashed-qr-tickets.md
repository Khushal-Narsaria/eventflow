# 0004 Opaque HMAC-derived QR tokens, stored only as hashes

**Context.** A QR ticket is a bearer credential. It must not reveal personal data, must not be forgeable, and a database leak must not yield usable tickets. The owner must still be able to display the ticket again.

**Decision.** At issue time the server creates a random 256-bit salt; the token is `HMAC-SHA256(TICKET_SECRET, salt)` (base64url). The database stores the salt and `SHA-256(token)`, never the token. The owner's ticket endpoint re-derives the token; staff views get metadata only. Check-in hashes the presented token, looks it up, checks that it belongs to the event and that the ticket is active, and records at most one check-in per registration. Raw tokens are redacted from logs.

**Consequences.** A database dump alone cannot reproduce tokens (the HMAC secret is required). Rotating `TICKET_SECRET` invalidates all outstanding tickets. A QR code proves possession, not identity; manual exceptions are audited.
