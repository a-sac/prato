import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { validRecurringQty } from '@prato/domain';
import { canStep, defaultQty, nextDueWeek, stepQty } from './recurring';

describe('stepQty', () => {
  it('unit steps by 1 inside 1..50', () => {
    expect(stepQty(1, 'unit', -1)).toBe(1);
    expect(stepQty(50, 'unit', 1)).toBe(50);
    expect(stepQty(3, 'unit', 1)).toBe(4);
    expect(canStep(1, 'unit', -1)).toBe(false);
  });

  it('g/ml follow the kitchen grid and every result is a valid recurring amount', () => {
    expect(stepQty(49, 'g', 1)).toBe(50);
    expect(stepQty(50, 'g', -1)).toBe(49);
    expect(stepQty(250, 'ml', -1)).toBe(245);
    expect(stepQty(1000, 'ml', -1)).toBe(990);
    expect(stepQty(25_000, 'g', 1)).toBe(25_000);
    expect(stepQty(1, 'g', -1)).toBe(1);
    fc.assert(
      fc.property(fc.constantFrom('g', 'ml'), fc.integer({ min: 1, max: 4000 }), (unit, n) => {
        let q = 1;
        for (let i = 0; i < n % 400; i++) q = stepQty(q, unit, 1);
        expect(validRecurringQty(q, unit)).toBe(true);
        const down = stepQty(q, unit, -1);
        expect(validRecurringQty(down, unit)).toBe(true);
        expect(down <= q).toBe(true);
        if (down !== q) expect(stepQty(down, unit, 1)).toBe(q);
      }),
      { seed: 41, numRuns: 200 },
    );
  });
});

describe('defaultQty', () => {
  it('uses the smallest valid pack, else 1 or 500', () => {
    expect(defaultQty({ unit: 'ml', packs: [1000, 250] })).toBe(250);
    expect(defaultQty({ unit: 'unit' })).toBe(1);
    expect(defaultQty({ unit: 'g' })).toBe(500);
    expect(defaultQty({ unit: 'g', packs: [333] })).toBe(500);
  });
});

describe('nextDueWeek', () => {
  const r = { everyWeeks: 2 as const, qty: 1, from: '2026-12-07' };
  it('is this week when due and the next due Monday otherwise', () => {
    expect(nextDueWeek(r, '2026-12-09')).toBe('2026-12-07');
    expect(nextDueWeek(r, '2026-12-16')).toBe('2026-12-21');
    expect(nextDueWeek(r, '2026-12-22')).toBe('2026-12-21');
    expect(nextDueWeek(r, '2026-12-01')).toBe('2026-12-07');
  });
});
