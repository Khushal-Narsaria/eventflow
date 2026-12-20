import { encodeId } from '@eventflow/shared';

const iso = (d) => (d ? new Date(d).toISOString() : null);

export function serializeEvent(e, extra = {}) {
  if (!e) return null;
  const out = {
    id: encodeId('event', e.id),
    org_id: encodeId('organization', e.org_id),
    org_name: e.org_name,
    title: e.title,
    description: e.description,
    category: e.category,
    location: e.location,
    location_type: e.location_type,
    timezone: e.timezone,
    status: e.status,
    starts_at: iso(e.starts_at),
    ends_at: iso(e.ends_at),
    registration_open_at: iso(e.registration_open_at),
    registration_close_at: iso(e.registration_close_at),
    capacity: e.capacity,
    cancellation_cutoff_hours: e.cancellation_cutoff_hours,
    eligible_email_domain: e.eligible_email_domain,
    cancel_reason: e.cancel_reason,
    version: e.version,
  };
  if (e.confirmed_count !== undefined) {
    out.availability = {
      confirmed: Number(e.confirmed_count),
      held: Number(e.held_count),
      seats_left: Math.max(0, e.capacity - Number(e.confirmed_count) - Number(e.held_count)),
      waitlist: e.waitlist_count !== undefined ? Number(e.waitlist_count) : undefined,
    };
  }
  if (e.checked_in_count !== undefined) out.checked_in_count = Number(e.checked_in_count);
  if (e.pending_offers !== undefined) out.pending_offers = Number(e.pending_offers);
  if (e.eligibility) out.eligibility = e.eligibility;
  return { ...out, ...extra };
}

export const serializeSession = (s) => ({
  id: encodeId('session', s.id),
  title: s.title,
  starts_at: iso(s.starts_at),
  ends_at: iso(s.ends_at),
  location: s.location,
  capacity: s.capacity,
});

export const serializeStaff = (s) => ({ user_id: encodeId('user', s.id), display_name: s.display_name, email: s.email });

export function serializeRegistration(r) {
  if (!r) return null;
  return {
    registration_id: encodeId('registration', r.id),
    event_id: encodeId('event', r.event_id),
    status: r.status,
    created_at: iso(r.created_at),
    cancelled_at: iso(r.cancelled_at),
    version: r.version,
  };
}

export function serializeMyRegistration(r) {
  return {
    ...serializeRegistration(r),
    event: {
      id: encodeId('event', r.event_id),
      title: r.event_title,
      starts_at: iso(r.starts_at),
      ends_at: iso(r.ends_at),
      timezone: r.timezone,
      location: r.location,
      status: r.event_status,
      cancellation_cutoff_hours: r.cancellation_cutoff_hours,
    },
    waitlist:
      r.waitlist_status
        ? {
            status: r.waitlist_status,
            position: r.waitlist_position !== null && r.waitlist_position !== undefined ? Number(r.waitlist_position) : null,
            offer_expires_at: iso(r.offer_expires_at),
          }
        : null,
    ticket: r.ticket_id ? { id: encodeId('ticket', r.ticket_id), status: r.ticket_status } : null,
    checked_in_at: iso(r.checked_in_at),
  };
}

export function serializeEventRegistration(r) {
  return {
    ...serializeRegistration(r),
    participant: { display_name: r.display_name, email: r.email },
    waitlist_status: r.waitlist_status,
    offer_expires_at: iso(r.offer_expires_at),
    ticket_status: r.ticket_status,
    checked_in_at: iso(r.checked_in_at),
  };
}

export const serializeHistory = (h) => ({
  old_status: h.old_status,
  new_status: h.new_status,
  reason: h.reason,
  actor: h.actor_name || 'system',
  occurred_at: iso(h.occurred_at),
});

export const serializeCheckin = (c) => ({
  checkin_id: encodeId('checkin', c.id),
  registration_id: encodeId('registration', c.registration_id),
  checked_in_at: iso(c.checked_in_at),
  method: c.method,
});

export const serializeReport = (j) => ({
  id: encodeId('report', j.id),
  event_id: encodeId('event', j.event_id),
  type: j.type,
  status: j.status,
  row_count: j.row_count,
  error: j.error,
  created_at: iso(j.created_at),
  completed_at: iso(j.completed_at),
  expires_at: iso(j.expires_at),
});

export const serializeNotification = (n) => ({
  id: encodeId('notification', n.id),
  type: n.type,
  payload: n.payload_json,
  read_at: iso(n.read_at),
  sent_at: iso(n.sent_at),
  created_at: iso(n.created_at),
});

export const serializeMembership = (m) => ({
  id: encodeId('membership', m.id),
  org_id: encodeId('organization', m.orgId ?? m.org_id),
  org_name: m.orgName ?? m.org_name,
  role: m.role,
});

export const serializeUser = (u) => ({
  id: encodeId('user', u.id),
  email: u.email,
  display_name: u.display_name,
  status: u.status,
  created_at: iso(u.created_at),
  memberships: u.memberships?.map(serializeMembership),
});

export const serializeAudit = (a) => ({
  id: encodeId('audit', a.id),
  org_id: encodeId('organization', a.org_id),
  actor: a.actor_name || null,
  action: a.action,
  resource_type: a.resource_type,
  resource_id: a.resource_id,
  request_id: a.request_id,
  metadata: a.metadata_json,
  timestamp: iso(a.timestamp),
});
