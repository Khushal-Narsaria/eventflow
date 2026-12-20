import { describe, expect, it } from 'vitest';
import { pct, utcIsoToZonedLocal, zonedLocalToUtcIso } from '../src/components/format.js';

describe('time-zone helpers', () => {
  it('converts event-local wall time to UTC and back', () => {
    expect(zonedLocalToUtcIso('2027-01-10T09:30', 'Asia/Kolkata')).toBe('2027-01-10T04:00:00.000Z');
    expect(zonedLocalToUtcIso('2027-07-01T09:00', 'America/New_York')).toBe('2027-07-01T13:00:00.000Z');
    expect(zonedLocalToUtcIso('2027-01-01T09:00', 'America/New_York')).toBe('2027-01-01T14:00:00.000Z');
    expect(utcIsoToZonedLocal('2027-01-10T04:00:00.000Z', 'Asia/Kolkata')).toBe('2027-01-10T09:30');
  });
  it('handles empty input and percentages', () => {
    expect(zonedLocalToUtcIso('', 'UTC')).toBeNull();
    expect(utcIsoToZonedLocal(null, 'UTC')).toBe('');
    expect(pct(0.6125)).toBe('61.3%');
    expect(pct(null)).toBe('—');
  });
});
