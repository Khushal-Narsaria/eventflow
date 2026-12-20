// Common contracts and constants shared by the API, worker and web apps.
// Keep this package dependency-free so it can run in Node and in the browser.

export const ROLES = Object.freeze({
  PARTICIPANT: 'PARTICIPANT', // implicit for every authenticated user
  ORGANIZER: 'ORGANIZER',
  STAFF: 'STAFF',
  ADMIN: 'ADMIN',
});

export const MEMBERSHIP_ROLES = Object.freeze([ROLES.ORGANIZER, ROLES.STAFF, ROLES.ADMIN]);

export const EVENT_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PUBLISHED: 'PUBLISHED',
  CLOSED: 'CLOSED',
  COMPLETED: 'COMPLETED',
  ARCHIVED: 'ARCHIVED',
  CANCELLED: 'CANCELLED',
});

// DRAFT -> PUBLISHED -> CLOSED -> COMPLETED -> ARCHIVED
// PUBLISHED or CLOSED -> CANCELLED (authorized organizer, with reason and notifications)
export const EVENT_TRANSITIONS = Object.freeze({
  DRAFT: ['PUBLISHED'],
  PUBLISHED: ['CLOSED', 'CANCELLED'],
  CLOSED: ['COMPLETED', 'CANCELLED'],
  COMPLETED: ['ARCHIVED'],
  ARCHIVED: [],
  CANCELLED: [],
});

export const REGISTRATION_STATUS = Object.freeze({
  REQUESTED: 'REQUESTED',
  CONFIRMED: 'CONFIRMED',
  WAITLISTED: 'WAITLISTED',
  OFFERED: 'OFFERED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
  CHECKED_IN: 'CHECKED_IN',
});

// Registration lifecycle (blueprint 04). Participants may also leave the waitlist
// or decline an offer, which is a cancellation of a not-yet-confirmed registration.
export const REGISTRATION_TRANSITIONS = Object.freeze({
  REQUESTED: ['CONFIRMED', 'WAITLISTED'],
  WAITLISTED: ['OFFERED', 'CANCELLED'],
  OFFERED: ['CONFIRMED', 'EXPIRED', 'CANCELLED'],
  CONFIRMED: ['CANCELLED', 'CHECKED_IN'],
  EXPIRED: [],
  CANCELLED: [],
  CHECKED_IN: [],
});

export const WAITLIST_STATUS = Object.freeze({
  WAITING: 'WAITING',
  OFFERED: 'OFFERED',
  ACCEPTED: 'ACCEPTED',
  EXPIRED: 'EXPIRED',
  CANCELLED: 'CANCELLED',
});

export const TICKET_STATUS = Object.freeze({ ACTIVE: 'ACTIVE', USED: 'USED', REVOKED: 'REVOKED' });

export const CHECKIN_RESULT = Object.freeze({
  CHECKED_IN: 'CHECKED_IN',
  ALREADY_CHECKED_IN: 'ALREADY_CHECKED_IN',
  INVALID: 'INVALID',
});

export const REPORT_TYPES = Object.freeze(['REGISTRATIONS_CSV', 'ATTENDANCE_CSV']);
export const REPORT_STATUS = Object.freeze({
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  DONE: 'DONE',
  FAILED: 'FAILED',
  EXPIRED: 'EXPIRED',
});

export const EVENT_CATEGORIES = Object.freeze([
  'CONFERENCE',
  'WORKSHOP',
  'SEMINAR',
  'MEETUP',
  'CULTURAL',
  'SPORTS',
  'CAREER_FAIR',
]);

export const LOCATION_TYPES = Object.freeze(['IN_PERSON', 'ONLINE', 'HYBRID']);

export const OUTBOX_TYPES = Object.freeze({
  REGISTRATION_CONFIRMED: 'REGISTRATION_CONFIRMED',
  REGISTRATION_WAITLISTED: 'REGISTRATION_WAITLISTED',
  REGISTRATION_CANCELLED: 'REGISTRATION_CANCELLED',
  WAITLIST_PROMOTE: 'WAITLIST_PROMOTE',
  WAITLIST_OFFERED: 'WAITLIST_OFFERED',
  OFFER_ACCEPTED: 'OFFER_ACCEPTED',
  OFFER_EXPIRED: 'OFFER_EXPIRED',
  CHECKIN_RECORDED: 'CHECKIN_RECORDED',
  EVENT_PUBLISHED: 'EVENT_PUBLISHED',
  EVENT_CANCELLED: 'EVENT_CANCELLED',
  EVENT_CAPACITY_REACHED: 'EVENT_CAPACITY_REACHED',
  REPORT_REQUESTED: 'REPORT_REQUESTED',
});

export const SOCKET_EVENTS = Object.freeze({
  SUBSCRIBE: 'event:subscribe',
  UNSUBSCRIBE: 'event:unsubscribe',
  CHECKIN: 'event:checkin',
  OCCUPANCY: 'event:occupancy',
});

// ---- Prefixed public identifiers (evt_123, reg_456, ci_789 ...) ----
export const ID_PREFIX = Object.freeze({
  organization: 'org',
  user: 'usr',
  event: 'evt',
  session: 'ses',
  registration: 'reg',
  ticket: 'tkt',
  checkin: 'ci',
  report: 'rpt',
  notification: 'ntf',
  membership: 'mem',
  audit: 'aud',
  model: 'mdl',
});

export function encodeId(kind, numericId) {
  if (numericId === null || numericId === undefined) return null;
  return `${ID_PREFIX[kind]}_${numericId}`;
}

/** Returns the positive integer id, or null when the value is not a well-formed id of that kind. */
export function decodeId(kind, value) {
  if (typeof value !== 'string') return null;
  const prefix = `${ID_PREFIX[kind]}_`;
  if (!value.startsWith(prefix)) return null;
  const digits = value.slice(prefix.length);
  if (!/^[1-9][0-9]{0,15}$/.test(digits)) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

export function canTransition(map, from, to) {
  return Array.isArray(map[from]) && map[from].includes(to);
}

// ---- KPI definitions (blueprint 14). Pure functions, unit-tested and reused by the API. ----
export function ratio(numerator, denominator) {
  if (!denominator) return null;
  return numerator / denominator;
}

export function computeKpis(c) {
  // c: { capacity, registrations, cancelled, confirmedActive, checkedIn, waitlistedEver, waitlistConverted }
  const eligibleConfirmed = c.confirmedActive + c.checkedIn; // confirmed seats still valid at close
  return {
    attendance_rate: ratio(c.checkedIn, eligibleConfirmed),
    capacity_utilization: ratio(c.checkedIn, c.capacity),
    cancellation_rate: ratio(c.cancelled, c.registrations),
    waitlist_conversion: ratio(c.waitlistConverted, c.waitlistedEver),
    no_show_rate: ratio(c.confirmedActive, eligibleConfirmed),
  };
}

// ---- Audit metadata redaction ----
const SENSITIVE_KEY = /pass(word)?|token|secret|authorization|cookie|hash|description|note|reason_text/i;

export function redact(value, depth = 0) {
  if (depth > 5 || value === null || value === undefined) return value;
  if (Array.isArray(value)) return value.map((v) => redact(v, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k) ? '[REDACTED]' : redact(v, depth + 1);
    }
    return out;
  }
  return value;
}
