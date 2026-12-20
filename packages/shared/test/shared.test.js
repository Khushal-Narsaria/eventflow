import { describe, expect, it } from 'vitest';
import {
  EVENT_TRANSITIONS, REGISTRATION_TRANSITIONS, canTransition, computeKpis, decodeId, encodeId, ratio, redact,
} from '../src/index.js';

describe('state machines', () => {
  it('follows the event lifecycle exactly', () => {
    expect(canTransition(EVENT_TRANSITIONS, 'DRAFT', 'PUBLISHED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'PUBLISHED', 'CLOSED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'CLOSED', 'COMPLETED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'COMPLETED', 'ARCHIVED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'PUBLISHED', 'CANCELLED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'CLOSED', 'CANCELLED')).toBe(true);
    expect(canTransition(EVENT_TRANSITIONS, 'DRAFT', 'CANCELLED')).toBe(false);
    expect(canTransition(EVENT_TRANSITIONS, 'ARCHIVED', 'PUBLISHED')).toBe(false);
    expect(canTransition(EVENT_TRANSITIONS, 'UNKNOWN', 'PUBLISHED')).toBe(false);
  });

  it('follows the registration transitions table', () => {
    expect(canTransition(REGISTRATION_TRANSITIONS, 'REQUESTED', 'CONFIRMED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'REQUESTED', 'WAITLISTED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'WAITLISTED', 'OFFERED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'OFFERED', 'CONFIRMED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'OFFERED', 'EXPIRED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'CONFIRMED', 'CANCELLED')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'CONFIRMED', 'CHECKED_IN')).toBe(true);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'CHECKED_IN', 'CANCELLED')).toBe(false);
    expect(canTransition(REGISTRATION_TRANSITIONS, 'EXPIRED', 'CONFIRMED')).toBe(false);
  });
});

describe('prefixed ids', () => {
  it('round-trips and rejects malformed values', () => {
    expect(encodeId('event', 42)).toBe('evt_42');
    expect(decodeId('event', 'evt_42')).toBe(42);
    expect(encodeId('event', null)).toBeNull();
    for (const bad of ['reg_42', 'evt_', 'evt_0', 'evt_01', 'evt_4a', 'evt_1 OR 1=1', 'evt_99999999999999999', 42, null]) {
      expect(decodeId('event', bad)).toBeNull();
    }
  });
});

describe('KPI definitions', () => {
  it('computes ratios with null for an empty denominator', () => {
    expect(ratio(1, 0)).toBeNull();
    expect(ratio(1, 4)).toBe(0.25);
  });

  it('matches the blueprint formulas', () => {
    const k = computeKpis({
      capacity: 100, registrations: 120, cancelled: 12, confirmedActive: 20, checkedIn: 60,
      waitlistedEver: 30, waitlistConverted: 9,
    });
    expect(k.attendance_rate).toBeCloseTo(60 / 80);
    expect(k.no_show_rate).toBeCloseTo(20 / 80);
    expect(k.capacity_utilization).toBeCloseTo(0.6);
    expect(k.cancellation_rate).toBeCloseTo(0.1);
    expect(k.waitlist_conversion).toBeCloseTo(0.3);
  });
});

describe('redaction', () => {
  it('masks sensitive keys at any depth and keeps the rest', () => {
    const out = redact({ email: 'a@b.co', password: 'x', nested: { refresh_token: 't', ok: 1 }, list: [{ secret: 's' }] });
    expect(out).toEqual({ email: 'a@b.co', password: '[REDACTED]', nested: { refresh_token: '[REDACTED]', ok: 1 }, list: [{ secret: '[REDACTED]' }] });
  });
});
