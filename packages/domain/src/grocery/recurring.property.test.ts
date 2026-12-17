import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { addDays, weekStart } from '../dates';
import {
  defaultRecurringQty,
  nextRecurringWeek,
  recurringDue,
  stepRecurringQty,
  validRecurringQty,
  type Recurring,
} from './recurring';

const day = fc.integer({ min: 0, max: 900 }).map((n) => addDays('2025-01-01', n));
const recurring = fc
  .tuple(fc.constantFrom<1 | 2 | 4>(1, 2, 4), day)
  .map(([everyWeeks, from]): Recurring => ({ everyWeeks, qty: 1, from }));

describe('nextRecurringWeek', () => {
  const r: Recurring = { everyWeeks: 2, qty: 1, from: '2026-12-07' };
  it('is this week when due and the next due Monday otherwise', () => {
    expect(nextRecurringWeek(r, '2026-12-09')).toBe('2026-12-07');
    expect(nextRecurringWeek(r, '2026-12-16')).toBe('2026-12-21');
    expect(nextRecurringWeek(r, '2026-12-22')).toBe('2026-12-21');
    expect(nextRecurringWeek(r, '2026-12-01')).toBe('2026-12-07');
  });

  it('is a due Monday on or after the current week, and the first one', () => {
    fc.assert(
      fc.property(recurring, day, (rec, today) => {
        const next = nextRecurringWeek(rec, today);
        expect(next >= weekStart(today)).toBe(true);
        expect(weekStart(next)).toBe(next);
        expect(recurringDue(rec, next)).toBe(true);
        for (let w = weekStart(today); w < next; w = addDays(w, 7)) {
          expect(recurringDue(rec, w)).toBe(false);
        }
      }),
      { seed: 41, numRuns: 200 },
    );
  });
});

describe('stepRecurringQty', () => {
  it('unit steps by 1 inside 1..50', () => {
    expect(stepRecurringQty(1, 'unit', -1)).toBe(1);
    expect(stepRecurringQty(50, 'unit', 1)).toBe(50);
    expect(stepRecurringQty(3, 'unit', 1)).toBe(4);
  });

  it('g/ml follow the kitchen grid and every result is a valid recurring amount', () => {
    expect(stepRecurringQty(49, 'g', 1)).toBe(50);
    expect(stepRecurringQty(50, 'g', -1)).toBe(49);
    expect(stepRecurringQty(1000, 'ml', -1)).toBe(990);
    expect(stepRecurringQty(25_000, 'g', 1)).toBe(25_000);
    expect(stepRecurringQty(1, 'g', -1)).toBe(1);
    fc.assert(
      fc.property(fc.constantFrom('g', 'ml'), fc.integer({ min: 0, max: 400 }), (unit, n) => {
        let q = 1;
        for (let i = 0; i < n; i++) q = stepRecurringQty(q, unit, 1);
        expect(validRecurringQty(q, unit)).toBe(true);
        const down = stepRecurringQty(q, unit, -1);
        expect(validRecurringQty(down, unit)).toBe(true);
        expect(down <= q).toBe(true);
        if (down !== q) expect(stepRecurringQty(down, unit, 1)).toBe(q);
      }),
      { seed: 41, numRuns: 200 },
    );
  });
});

describe('defaultRecurringQty', () => {
  it('uses the smallest valid pack, else 1 or 500', () => {
    expect(defaultRecurringQty({ unit: 'ml', packs: [1000, 250] })).toBe(250);
    expect(defaultRecurringQty({ unit: 'unit' })).toBe(1);
    expect(defaultRecurringQty({ unit: 'g' })).toBe(500);
    expect(defaultRecurringQty({ unit: 'g', packs: [333] })).toBe(500);
  });
});
