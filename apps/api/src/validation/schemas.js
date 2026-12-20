import { z } from 'zod';
import { decodeId, EVENT_CATEGORIES, LOCATION_TYPES, MEMBERSHIP_ROLES, REPORT_TYPES, REGISTRATION_STATUS } from '@eventflow/shared';

/** Prefixed id (evt_123) -> positive integer; malformed ids are a 404, not a 500. */
export const idOf = (kind) =>
  z.string().transform((value, ctx) => {
    const id = decodeId(kind, value);
    if (id === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Invalid ${kind} id` });
      return z.NEVER;
    }
    return id;
  });

const isoDate = z
  .string()
  .datetime({ offset: true, message: 'Must be an ISO-8601 timestamp' })
  .transform((s) => new Date(s));

const timezone = z.string().max(64).refine((tz) => {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}, 'Unknown IANA time zone');

const text = (max) => z.string().trim().max(max);

// ---------- auth ----------
export const registerAccountBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10, 'Password must be at least 10 characters').max(200),
  display_name: text(120).min(1),
});

export const loginBody = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(1).max(200),
});

// ---------- events ----------
const eventFields = {
  title: text(200).min(3),
  description: text(5000).optional().nullable(),
  category: z.enum(EVENT_CATEGORIES),
  location: text(200).optional().nullable(),
  location_type: z.enum(LOCATION_TYPES).default('IN_PERSON'),
  timezone: timezone.default('UTC'),
  starts_at: isoDate,
  ends_at: isoDate,
  registration_open_at: isoDate,
  registration_close_at: isoDate,
  capacity: z.coerce.number().int().min(1).max(100000),
  cancellation_cutoff_hours: z.coerce.number().int().min(0).max(720).default(24),
  eligible_email_domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9.-]+\.[a-z]{2,}$/, 'Invalid domain')
    .optional()
    .nullable(),
};

export const createEventBody = z
  .object({ org_id: idOf('organization'), ...eventFields })
  .strict()
  .superRefine(scheduleRefinement);

export const updateEventBody = z
  .object({
    version: z.coerce.number().int().positive(),
    ...Object.fromEntries(Object.entries(eventFields).map(([k, v]) => [k, v.optional()])),
  })
  .strict();

export function scheduleRefinement(v, ctx) {
  if (v.ends_at && v.starts_at && v.ends_at <= v.starts_at)
    ctx.addIssue({ code: 'custom', path: ['ends_at'], message: 'ends_at must be after starts_at' });
  if (v.registration_open_at && v.registration_close_at && v.registration_close_at <= v.registration_open_at)
    ctx.addIssue({ code: 'custom', path: ['registration_close_at'], message: 'Registration must close after it opens' });
  if (v.registration_close_at && v.starts_at && v.registration_close_at > v.starts_at)
    ctx.addIssue({ code: 'custom', path: ['registration_close_at'], message: 'Registration must close by the event start' });
}

export const eventIdParams = z.object({ id: idOf('event') });
export const versionBody = z.object({ version: z.coerce.number().int().positive() }).strict();
export const cancelEventBody = z.object({ version: z.coerce.number().int().positive(), reason: text(500).min(5) }).strict();

export const listEventsQuery = z.object({
  q: text(100).optional(),
  category: z.enum(EVENT_CATEGORIES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(12),
});

export const sessionBody = z
  .object({
    title: text(200).min(1),
    starts_at: isoDate,
    ends_at: isoDate,
    location: text(200).optional().nullable(),
    capacity: z.coerce.number().int().min(1).optional().nullable(),
  })
  .strict()
  .refine((v) => v.ends_at > v.starts_at, { message: 'ends_at must be after starts_at', path: ['ends_at'] });
export const sessionParams = z.object({ id: idOf('event'), sessionId: idOf('session') });

export const staffBody = z.object({ email: z.string().trim().toLowerCase().email() }).strict();
export const staffParams = z.object({ id: idOf('event'), userId: idOf('user') });

// ---------- registrations ----------
export const registerBody = z.object({ accept_terms: z.literal(true, { message: 'You must accept the terms' }) }).strict();
export const idempotencyKeyHeader = z.string().trim().min(8).max(100).regex(/^[A-Za-z0-9_-]+$/);
export const registrationIdParams = z.object({ id: idOf('registration') });
export const cancelRegistrationBody = z.object({ reason: text(200).optional() }).strict();

export const listRegistrationsQuery = z.object({
  status: z.enum(Object.values(REGISTRATION_STATUS)).optional(),
  q: text(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

// ---------- check-in ----------
export const checkinBody = z.union([
  z.object({ ticket_token: z.string().trim().min(20).max(200) }).strict(),
  z.object({ registration_id: idOf('registration'), exception_reason: text(300).min(5) }).strict(),
]);
export const checkinQueueQuery = z.object({ q: text(100).optional() });

// ---------- reports ----------
export const createReportBody = z.object({ event_id: idOf('event'), type: z.enum(REPORT_TYPES) }).strict();
export const reportIdParams = z.object({ id: idOf('report') });
export const reportQuery = z.object({ download: z.enum(['1', 'true']).optional() });

// ---------- me ----------
export const notificationIdParams = z.object({ id: idOf('notification') });

// ---------- admin ----------
export const adminUsersQuery = z.object({
  q: text(100).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export const userIdParams = z.object({ id: idOf('user') });
export const membershipBody = z.object({ org_id: idOf('organization'), role: z.enum(MEMBERSHIP_ROLES) }).strict();
export const membershipIdParams = z.object({ id: idOf('membership') });
export const userStatusBody = z.object({ status: z.enum(['ACTIVE', 'DISABLED']) }).strict();
export const auditQuery = z.object({
  org_id: idOf('organization').optional(),
  action: text(80).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
