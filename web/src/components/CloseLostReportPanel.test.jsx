import { describe, expect, it, vi } from 'vitest';
import { formatDate, formatTime } from './CloseLostReportPanel.jsx';

/*
 * The panel pulls formatters through components that import the shared
 * Supabase client. Stub it so the suite runs in a clean checkout without a
 * web/.env file, matching the convention in the lib/*.test.js suites.
 */
vi.mock('../lib/supabase.js', () => ({ supabase: null }));

/*
 * The counter panel shows date_lost and the optional time_lost (issue #188).
 * Both are pure formatters next to the component; their output is what the
 * officer reads aloud at the counter, so the edge cases are pinned here.
 */

/** 12-hour clock in the same locale the panel uses ("2:30 pm"). */
function clock(hour, minute) {
  const probe = new Date();
  probe.setHours(hour, minute, 0, 0);
  return new Intl.DateTimeFormat('en-GB', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(probe);
}

describe('formatTime', () => {
  it('renders an afternoon time with a 12-hour clock', () => {
    expect(formatTime('14:30')).toBe(clock(14, 30));
    expect(formatTime('14:30')).toBe('2:30 pm');
  });

  it('renders a Postgres time with seconds and fractional seconds', () => {
    expect(formatTime('14:30:00')).toBe('2:30 pm');
    expect(formatTime('14:30:45.123456')).toBe('2:30 pm');
  });

  it('turns midnight hour and minute into 12:xx am', () => {
    expect(formatTime('00:05')).toBe('12:05 am');
    expect(formatTime('00:00')).toBe('12:00 am');
  });

  it('turns noon into 12:xx pm', () => {
    expect(formatTime('12:00')).toBe('12:00 pm');
  });

  it('renders a morning, single-digit hour without a leading zero', () => {
    expect(formatTime('09:05')).toBe('9:05 am');
    expect(formatTime('23:59')).toBe('11:59 pm');
  });

  it('returns null for an empty or missing value so the row is omitted', () => {
    for (const value of [null, undefined, '', '   ']) {
      expect(formatTime(value)).toBeNull();
    }
  });

  it('returns null for malformed or out-of-range time strings', () => {
    for (const value of [
      'not a time',
      '14',
      '14:3',
      '1430',
      '2:30 PM',
      '14:30:00Z',
      '24:00',
      '12:60',
      ' 14:30 ',
    ]) {
      expect(formatTime(value)).toBeNull();
    }
  });
});

describe('formatDate', () => {
  it('renders an ISO date as a day month year', () => {
    expect(formatDate('2026-11-10')).toBe('10 Nov 2026');
  });

  it('returns null for an empty or unparseable date so the row is omitted', () => {
    expect(formatDate(null)).toBeNull();
    expect(formatDate('')).toBeNull();
    expect(formatDate('not-a-date')).toBeNull();
  });
});
