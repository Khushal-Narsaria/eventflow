import { describe, expect, it } from 'vitest';
import { csvCell } from '../src/jobs/reportExport.js';

describe('csvCell', () => {
  it('neutralizes spreadsheet formulas', () => {
    for (const v of ['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx']) expect(csvCell(v).replace(/^"/, '').startsWith("'")).toBe(true);
  });
  it('quotes separators and escapes quotes', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
  });
  it('renders null, numbers and dates', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(3)).toBe('3');
    expect(csvCell(new Date('2027-01-01T00:00:00Z'))).toBe('2027-01-01T00:00:00.000Z');
  });
});
