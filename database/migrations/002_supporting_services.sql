-- 002: Supporting services (blueprint 06).

CREATE TABLE refresh_sessions (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id     BIGINT UNSIGNED NOT NULL,
  family_id   CHAR(36)        NOT NULL,
  token_hash  CHAR(64)        NOT NULL,
  expires_at  DATETIME(3)     NOT NULL,
  revoked_at  DATETIME(3)     NULL,
  replaced_by BIGINT UNSIGNED NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_refresh_token_hash (token_hash),
  KEY ix_refresh_family (family_id),
  KEY ix_refresh_user (user_id),
  CONSTRAINT fk_refresh_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE idempotency_keys (
  id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id         BIGINT UNSIGNED NOT NULL,
  scope           VARCHAR(100)    NOT NULL,
  idem_key        VARCHAR(100)    NOT NULL,
  request_hash    CHAR(64)        NOT NULL,
  result_id       BIGINT UNSIGNED NULL,
  expires_at      DATETIME(3)     NOT NULL,
  created_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_idempotency (user_id, scope, idem_key),
  CONSTRAINT fk_idempotency_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE outbox_events (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  type          VARCHAR(60)     NOT NULL,
  payload_json  JSON            NOT NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  published_at  DATETIME(3)     NULL,
  PRIMARY KEY (id),
  KEY ix_outbox_pending (published_at, id)
) ENGINE=InnoDB;

CREATE TABLE notifications (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  user_id       BIGINT UNSIGNED NOT NULL,
  type          VARCHAR(60)     NOT NULL,
  payload_json  JSON            NOT NULL,
  dedupe_key    VARCHAR(150)    NOT NULL,
  read_at       DATETIME(3)     NULL,
  sent_at       DATETIME(3)     NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_notification_dedupe (dedupe_key),
  KEY ix_notifications_user (user_id, created_at),
  CONSTRAINT fk_notification_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE audit_logs (
  id             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id         BIGINT UNSIGNED NULL,
  actor_id       BIGINT UNSIGNED NULL,
  action         VARCHAR(80)     NOT NULL,
  resource_type  VARCHAR(40)     NOT NULL,
  resource_id    VARCHAR(40)     NULL,
  request_id     VARCHAR(64)     NULL,
  metadata_json  JSON            NULL,
  timestamp      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE report_jobs (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id        BIGINT UNSIGNED NOT NULL,
  event_id      BIGINT UNSIGNED NOT NULL,
  requested_by  BIGINT UNSIGNED NOT NULL,
  type          ENUM('REGISTRATIONS_CSV','ATTENDANCE_CSV') NOT NULL,
  status        ENUM('QUEUED','RUNNING','DONE','FAILED','EXPIRED') NOT NULL DEFAULT 'QUEUED',
  artifact_key  VARCHAR(120)    NULL,
  row_count     INT UNSIGNED    NULL,
  error         VARCHAR(300)    NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  completed_at  DATETIME(3)     NULL,
  expires_at    DATETIME(3)     NULL,
  PRIMARY KEY (id),
  KEY ix_report_org (org_id, created_at),
  CONSTRAINT fk_report_org   FOREIGN KEY (org_id)       REFERENCES organizations(id),
  CONSTRAINT fk_report_event FOREIGN KEY (event_id)     REFERENCES events(id),
  CONSTRAINT fk_report_user  FOREIGN KEY (requested_by) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE event_daily_metrics (
  event_id       BIGINT UNSIGNED NOT NULL,
  metric_date    DATE            NOT NULL,
  registrations  INT UNSIGNED    NOT NULL DEFAULT 0,
  cancellations  INT UNSIGNED    NOT NULL DEFAULT 0,
  checkins       INT UNSIGNED    NOT NULL DEFAULT 0,
  refreshed_at   DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (event_id, metric_date),
  CONSTRAINT fk_metrics_event FOREIGN KEY (event_id) REFERENCES events(id)
) ENGINE=InnoDB;

CREATE TABLE model_registry (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  model_name       VARCHAR(80)     NOT NULL,
  version          VARCHAR(40)     NOT NULL,
  training_cutoff  DATETIME(3)     NOT NULL,
  artifact_path    VARCHAR(255)    NOT NULL,
  metrics_json     JSON            NOT NULL,
  created_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_model_version (model_name, version)
) ENGINE=InnoDB;

CREATE TABLE attendance_forecasts (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id         BIGINT UNSIGNED NOT NULL,
  as_of            DATETIME(3)     NOT NULL,
  model_id         BIGINT UNSIGNED NOT NULL,
  predicted_count  INT UNSIGNED    NOT NULL,
  lower_bound      INT UNSIGNED    NULL,
  upper_bound      INT UNSIGNED    NULL,
  data_source      ENUM('synthetic','live') NOT NULL DEFAULT 'synthetic',
  created_at       DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_forecast (event_id, as_of, model_id),
  CONSTRAINT fk_forecast_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT fk_forecast_model FOREIGN KEY (model_id) REFERENCES model_registry(id)
) ENGINE=InnoDB;
