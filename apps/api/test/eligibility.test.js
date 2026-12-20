import { describe, expect, it } from 'vitest';
import { cancellationAllowed, evaluateEligibility, hasFreeSeat } from '../src/services/eligibility.js';

const now = new Date('2027-03-01T12:00:00Z');
const event = {
  status: 'PUBLISHED',
  registration_open_at: '2027-02-01T00:00:00Z',
  registration_close_at: '2027-03-10T00:00:00Z',
  starts_at: '2027-03-11T10:00:00Z',
  cancellation_cutoff_hours: 24,
  eligible_email_domain: null,
};

describe('eligibility', () => {
  it('accepts an active user inside the window', () => {
    expect(evaluateEligibility(event, { email: 'a@x.test', status: 'ACTIVE' }, now).eligible).toBe(true);
  });
  it.each([
    [{ ...event, status: 'DRAFT' }, 'EVENT_NOT_OPEN'],
    [{ ...event, registration_open_at: '2027-03-02T00:00:00Z' }, 'REGISTRATION_NOT_OPEN'],
    [{ ...event, registration_close_at: '2027-02-28T00:00:00Z' }, 'REGISTRATION_CLOSED'],
  ])('rejects closed windows and unpublished events (%#)', (e, code) => {
    expect(evaluateEligibility(e, null, now).code).toBe(code);
  });
  it('enforces the email-domain rule case-insensitively and disabled accounts', () => {
    const restricted = { ...event, eligible_email_domain: 'northbridge.test' };
    expect(evaluateEligibility(restricted, { email: 'S@NorthBridge.TEST', status: 'ACTIVE' }, now).eligible).toBe(true);
    expect(evaluateEligibility(restricted, { email: 's@evil-northbridge.test', status: 'ACTIVE' }, now).code).toBe('NOT_ELIGIBLE');
    expect(evaluateEligibility(event, { email: 'a@x.test', status: 'DISABLED' }, now).code).toBe('ACCOUNT_DISABLED');
  });
  it('applies the cancellation cutoff', () => {
    expect(cancellationAllowed(event, new Date('2027-03-10T09:59:00Z'))).toBe(true);
    expect(cancellationAllowed(event, new Date('2027-03-10T10:00:00Z'))).toBe(false);
  });
  it('counts held offers against capacity', () => {
    expect(hasFreeSeat({ capacity: 2, confirmed_count: 1, held_count: 0 })).toBe(true);
    expect(hasFreeSeat({ capacity: 2, confirmed_count: 1, held_count: 1 })).toBe(false);
  });
});
