import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, daysBetween, isIsoDate, localIsoDate, weekdayOf, weekStart } from './dates';
import { dateArb } from '../test/arbitraries/context';

describe('dates', () => {
  it('validates edge cases', () => {
    expect(isIsoDate('2026-02-30')).toBe(false);
    expect(isIsoDate('2028-02-29')).toBe(true);
    expect(isIsoDate('2100-02-29')).toBe(false);
    expect(isIsoDate('2000-02-29')).toBe(true);
    expect(isIsoDate('2026-13-01')).toBe(false);
    expect(isIsoDate('2026-04-31')).toBe(false);
    expect(isIsoDate('2026-1-01')).toBe(false);
    expect(isIsoDate(5)).toBe(false);
  });
  it('weekdays', () => {
    expect(weekdayOf('2026-11-30')).toBe(0);
    expect(weekdayOf('2026-12-06')).toBe(6);
    expect(weekdayOf('1970-01-01')).toBe(3);
  });
  it('crosses year boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });
  it('properties', () => {
    fc.assert(
      fc.property(dateArb, fc.integer({ min: -800, max: 800 }), (d, n) => {
        expect(weekdayOf(addDays(d, 7))).toBe(weekdayOf(d));
        expect(daysBetween(d, addDays(d, n))).toBe(n);
        expect(addDays(addDays(d, n), -n)).toBe(d);
        expect(isIsoDate(addDays(d, n))).toBe(true);
      }),
      { numRuns: 300 },
    );
  });
});

const LISBON = 'Europe/Lisbon';
const HOUR = 3_600_000;

/** Last Sunday of `month` (1-based) in `year`, at 01:00 UTC: when EU summer time starts/ends. */
function lastSunday0100Utc(year: number, month: number): number {
  const lastDay = new Date(Date.UTC(year, month, 0));
  const back = lastDay.getUTCDay(); // 0 = Sunday
  return Date.UTC(year, month - 1, lastDay.getUTCDate() - back, 1);
}

/** Brute-force model of Lisbon: UTC+1 between the EU transitions, else UTC+0. */
function lisbonModel(ms: number): string {
  const y = new Date(ms).getUTCFullYear();
  const summer = ms >= lastSunday0100Utc(y, 3) && ms < lastSunday0100Utc(y, 10);
  return new Date(ms + (summer ? HOUR : 0)).toISOString().slice(0, 10);
}

describe('localIsoDate (029b AC5)', () => {
  it.each([
    ['2026-03-29T00:59:59Z', '2026-03-29'],
    ['2026-06-30T23:30:00Z', '2026-07-01'],
    ['2026-10-25T23:30:00Z', '2026-10-25'],
    ['2026-12-31T23:59:59Z', '2026-12-31'],
    ['2027-03-28T01:00:00Z', '2027-03-28'],
  ])('%s in Lisbon is %s', (iso, want) => {
    expect(localIsoDate(Date.parse(iso), LISBON)).toBe(want);
  });

  it('honours the zone it is given', () => {
    const ms = Date.parse('2026-06-30T23:30:00Z');
    expect(localIsoDate(ms, 'UTC')).toBe('2026-06-30');
    expect(localIsoDate(ms, 'Asia/Tokyo')).toBe('2026-07-01');
    expect(localIsoDate(ms, 'America/New_York')).toBe('2026-06-30');
  });

  it('D agrees with a UTC+0/UTC+1 model across the 2026-2028 transitions', () => {
    const transitions = [2026, 2027, 2028].flatMap((y) => [
      lastSunday0100Utc(y, 3),
      lastSunday0100Utc(y, 10),
    ]);
    const near = fc
      .tuple(fc.constantFrom(...transitions), fc.integer({ min: -26 * HOUR, max: 26 * HOUR }))
      .map(([t, d]) => t + d);
    const any = fc.integer({
      min: Date.parse('2026-01-01T00:00:00Z'),
      max: Date.parse('2028-12-31T23:59:59Z'),
    });
    fc.assert(
      fc.property(fc.oneof(near, any), (ms) => {
        expect(localIsoDate(ms, LISBON)).toBe(lisbonModel(ms));
      }),
      { numRuns: 500, seed: 2902 },
    );
  });
});

describe('weekStart (029b AC5)', () => {
  it('is the Monday on or before the date', () => {
    expect(weekStart('2026-12-02')).toBe('2026-11-30');
    expect(weekStart('2026-11-30')).toBe('2026-11-30');
    expect(weekStart('2026-12-06')).toBe('2026-11-30');
    expect(weekStart('2027-01-01')).toBe('2026-12-28');
  });

  it('D lands on a Monday at most six days back', () => {
    fc.assert(
      fc.property(dateArb, (d) => {
        const s = weekStart(d);
        expect(weekdayOf(s)).toBe(0);
        const n = daysBetween(s, d);
        expect(n).toBeGreaterThanOrEqual(0);
        expect(n).toBeLessThanOrEqual(6);
      }),
      { numRuns: 300, seed: 2902 },
    );
  });
});
