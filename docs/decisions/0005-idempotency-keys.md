# 0005 Client idempotency keys for registration

**Context.** Users double-click, mobile networks drop responses, and clients retry. A retry must not create a second registration or move someone to the waitlist.

**Decision.** The SPA generates an `Idempotency-Key` per registration attempt and reuses it on retry. The API stores `(user_id, scope = register:<event>, key)` with a hash of the request and the resulting registration id in the same transaction as the registration. A repeated key returns the original outcome with HTTP 200; the same key with a different request body is rejected with 422 `IDEMPOTENCY_KEY_REUSED`. Without a key, `UNIQUE (event_id, user_id)` still guarantees one registration and the duplicate returns the existing one (200).

**Consequences.** Retries are safe end to end. Keys are scoped per user and per event, so one user cannot replay another user's key.
