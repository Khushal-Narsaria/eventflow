-- 001: Core entities (blueprint 05). MySQL 8, InnoDB, all timestamps stored in UTC.

CREATE TABLE organizations (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(200)    NOT NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE users (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(254)    NOT NULL,
  password_hash VARCHAR(255)    NOT NULL,
  display_name  VARCHAR(120)    NOT NULL,
  status        ENUM('ACTIVE','DISABLED') NOT NULL DEFAULT 'ACTIVE',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB;

CREATE TABLE memberships (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id      BIGINT UNSIGNED NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  role        ENUM('ORGANIZER','STAFF','ADMIN') NOT NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_membership (org_id, user_id, role),
  KEY ix_membership_user (user_id),
  CONSTRAINT fk_membership_org  FOREIGN KEY (org_id)  REFERENCES organizations(id),
  CONSTRAINT fk_membership_user FOREIGN KEY (user_id) REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE events (
  id                        BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  org_id                    BIGINT UNSIGNED NOT NULL,
  owner_id                  BIGINT UNSIGNED NOT NULL,
  title                     VARCHAR(200)    NOT NULL,
  description               TEXT            NULL,
  category                  ENUM('CONFERENCE','WORKSHOP','SEMINAR','MEETUP','CULTURAL','SPORTS','CAREER_FAIR') NOT NULL,
  location                  VARCHAR(200)    NULL,
  location_type             ENUM('IN_PERSON','ONLINE','HYBRID') NOT NULL DEFAULT 'IN_PERSON',
  timezone                  VARCHAR(64)     NOT NULL DEFAULT 'UTC',
  status                    ENUM('DRAFT','PUBLISHED','CLOSED','COMPLETED','ARCHIVED','CANCELLED') NOT NULL DEFAULT 'DRAFT',
  starts_at                 DATETIME(3)     NOT NULL,
  ends_at                   DATETIME(3)     NOT NULL,
  registration_open_at      DATETIME(3)     NOT NULL,
  registration_close_at     DATETIME(3)     NOT NULL,
  capacity                  INT UNSIGNED    NOT NULL,
  cancellation_cutoff_hours INT UNSIGNED    NOT NULL DEFAULT 24,
  eligible_email_domain     VARCHAR(253)    NULL,
  cancel_reason             VARCHAR(500)    NULL,
  version                   INT UNSIGNED    NOT NULL DEFAULT 1,
  created_at                DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at                DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  CONSTRAINT fk_events_org   FOREIGN KEY (org_id)   REFERENCES organizations(id),
  CONSTRAINT fk_events_owner FOREIGN KEY (owner_id) REFERENCES users(id),
  CONSTRAINT ck_events_schedule CHECK (ends_at > starts_at),
  CONSTRAINT ck_events_window   CHECK (registration_close_at > registration_open_at),
  CONSTRAINT ck_events_capacity CHECK (capacity > 0)
) ENGINE=InnoDB;

CREATE TABLE event_staff (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id    BIGINT UNSIGNED NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_event_staff (event_id, user_id),
  KEY ix_event_staff_user (user_id),
  CONSTRAINT fk_event_staff_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT fk_event_staff_user  FOREIGN KEY (user_id)  REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE sessions (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id    BIGINT UNSIGNED NOT NULL,
  title       VARCHAR(200)    NOT NULL,
  starts_at   DATETIME(3)     NOT NULL,
  ends_at     DATETIME(3)     NOT NULL,
  location    VARCHAR(200)    NULL,
  capacity    INT UNSIGNED    NULL,
  PRIMARY KEY (id),
  KEY ix_sessions_event (event_id, starts_at),
  CONSTRAINT fk_sessions_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT ck_sessions_schedule CHECK (ends_at > starts_at)
) ENGINE=InnoDB;

CREATE TABLE registrations (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_id      BIGINT UNSIGNED NOT NULL,
  user_id       BIGINT UNSIGNED NOT NULL,
  status        ENUM('REQUESTED','CONFIRMED','WAITLISTED','OFFERED','EXPIRED','CANCELLED','CHECKED_IN') NOT NULL,
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  cancelled_at  DATETIME(3)     NULL,
  version       INT UNSIGNED    NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY uq_registration_event_user (event_id, user_id),
  UNIQUE KEY uq_registration_id_event (id, event_id),
  KEY ix_registration_user (user_id),
  CONSTRAINT fk_registration_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT fk_registration_user  FOREIGN KEY (user_id)  REFERENCES users(id)
) ENGINE=InnoDB;

-- event_id is denormalized for the per-event FIFO query; the composite FK guarantees
-- it always matches the registration's event (integrity check).
CREATE TABLE waitlist_entries (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  registration_id  BIGINT UNSIGNED NOT NULL,
  event_id         BIGINT UNSIGNED NOT NULL,
  queued_at        DATETIME(6)     NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  status           ENUM('WAITING','OFFERED','ACCEPTED','EXPIRED','CANCELLED') NOT NULL DEFAULT 'WAITING',
  offer_expires_at DATETIME(3)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_waitlist_registration (registration_id),
  CONSTRAINT fk_waitlist_registration FOREIGN KEY (registration_id, event_id)
    REFERENCES registrations(id, event_id)
) ENGINE=InnoDB;

CREATE TABLE capacity_counters (
  event_id        BIGINT UNSIGNED NOT NULL,
  capacity        INT UNSIGNED    NOT NULL,
  confirmed_count INT UNSIGNED    NOT NULL DEFAULT 0,
  held_count      INT UNSIGNED    NOT NULL DEFAULT 0,
  PRIMARY KEY (event_id),
  CONSTRAINT fk_capacity_event FOREIGN KEY (event_id) REFERENCES events(id),
  CONSTRAINT ck_capacity_no_overbooking CHECK (confirmed_count + held_count <= capacity)
) ENGINE=InnoDB;

-- token_hash = SHA-256 of the opaque QR token. The token itself is never stored.
CREATE TABLE tickets (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  registration_id  BIGINT UNSIGNED NOT NULL,
  token_hash       CHAR(64)        NOT NULL,
  token_salt       CHAR(64)        NOT NULL,
  status           ENUM('ACTIVE','USED','REVOKED') NOT NULL DEFAULT 'ACTIVE',
  issued_at        DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  revoked_at       DATETIME(3)     NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_ticket_registration (registration_id),
  UNIQUE KEY uq_ticket_token_hash (token_hash),
  CONSTRAINT fk_ticket_registration FOREIGN KEY (registration_id) REFERENCES registrations(id)
) ENGINE=InnoDB;

CREATE TABLE checkins (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  registration_id  BIGINT UNSIGNED NOT NULL,
  ticket_id        BIGINT UNSIGNED NOT NULL,
  checked_in_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  staff_id         BIGINT UNSIGNED NOT NULL,
  method           ENUM('QR','MANUAL') NOT NULL DEFAULT 'QR',
  exception_reason VARCHAR(300)    NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_checkin_registration (registration_id),
  CONSTRAINT fk_checkin_registration FOREIGN KEY (registration_id) REFERENCES registrations(id),
  CONSTRAINT fk_checkin_ticket       FOREIGN KEY (ticket_id)       REFERENCES tickets(id),
  CONSTRAINT fk_checkin_staff        FOREIGN KEY (staff_id)        REFERENCES users(id)
) ENGINE=InnoDB;

CREATE TABLE registration_history (
  id               BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  registration_id  BIGINT UNSIGNED NOT NULL,
  old_status       VARCHAR(20)     NULL,
  new_status       VARCHAR(20)     NOT NULL,
  actor_id         BIGINT UNSIGNED NULL,
  reason           VARCHAR(200)    NULL,
  occurred_at      DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY ix_history_registration (registration_id, occurred_at),
  CONSTRAINT fk_history_registration FOREIGN KEY (registration_id) REFERENCES registrations(id),
  CONSTRAINT fk_history_actor        FOREIGN KEY (actor_id)        REFERENCES users(id)
) ENGINE=InnoDB;
