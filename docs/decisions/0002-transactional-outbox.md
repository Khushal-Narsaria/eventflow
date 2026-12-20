# 0002 Transactional outbox + BullMQ for side effects

**Context.** Confirmation emails, waitlist offers, offer expiry, live occupancy updates and report exports must happen after a registration commits, must not be lost if a process crashes, and must not be duplicated when a job is retried.

**Decision.** Services write an `outbox_events` row in the same transaction as the state change. The worker polls unpublished rows and enqueues BullMQ jobs with `jobId = outbox-<id>` (BullMQ ignores a duplicate job id), then sets `published_at`. Handlers are idempotent: notifications use a unique `dedupe_key`; promotion and expiry re-check state under the counter lock; report exports skip finished jobs. Jobs retry 5 times with exponential backoff.

**Consequences.** At-least-once delivery with effectively-once effects. A crash between enqueue and `published_at` re-enqueues the same job id (tested). Side effects lag the commit by up to the poll interval (500 ms). Redis loss delays but never loses work, because MySQL holds the outbox.
