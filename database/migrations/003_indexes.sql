-- 003: Index strategy (blueprint 06). Compare plans with EXPLAIN before/after (docs/architecture/performance-report.md).

CREATE INDEX ix_reg_event_status
  ON registrations(event_id, status);

CREATE INDEX ix_events_org_start
  ON events(org_id, starts_at);

CREATE INDEX ix_wait_queue
  ON waitlist_entries(status, queued_at, id);

CREATE INDEX ix_audit_org_time
  ON audit_logs(org_id, timestamp);

-- Per-event FIFO waitlist head lookup on the denormalized, FK-checked event_id.
CREATE INDEX ix_wait_event_queue
  ON waitlist_entries(event_id, status, queued_at, id);

-- Public catalog: published events ordered by start time.
CREATE INDEX ix_events_status_start
  ON events(status, starts_at, id);
