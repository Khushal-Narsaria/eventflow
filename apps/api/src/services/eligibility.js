import { EVENT_STATUS } from '@eventflow/shared';

/**
 * Pure eligibility rules (unit-tested). Returns { eligible, code, message }.
 * The same function drives the public catalog badge and the transactional check.
 */
export function evaluateEligibility(event, user, now = new Date()) {
  if (!event || event.status !== EVENT_STATUS.PUBLISHED)
    return { eligible: false, code: 'EVENT_NOT_OPEN', message: 'This event is not open for registration' };
  if (now < new Date(event.registration_open_at))
    return { eligible: false, code: 'REGISTRATION_NOT_OPEN', message: 'Registration has not opened yet' };
  if (now > new Date(event.registration_close_at))
    return { eligible: false, code: 'REGISTRATION_CLOSED', message: 'Registration is closed' };
  if (user) {
    if (user.status && user.status !== 'ACTIVE')
      return { eligible: false, code: 'ACCOUNT_DISABLED', message: 'Account is disabled' };
    if (event.eligible_email_domain) {
      const domain = String(user.email || '').split('@')[1]?.toLowerCase();
      if (domain !== event.eligible_email_domain.toLowerCase())
        return {
          eligible: false,
          code: 'NOT_ELIGIBLE',
          message: `Only @${event.eligible_email_domain} accounts can register`,
        };
    }
  }
  return { eligible: true, code: 'ELIGIBLE', message: 'Eligible to register' };
}

/** Cancellation policy: confirmed seats can be released until N hours before start. */
export function cancellationAllowed(event, now = new Date()) {
  const cutoff = new Date(new Date(event.starts_at).getTime() - event.cancellation_cutoff_hours * 3600_000);
  return now < cutoff;
}

/** Seat decision under the counter lock: confirm only if a seat is free. */
export const hasFreeSeat = (counter) => counter.confirmed_count + counter.held_count < counter.capacity;
