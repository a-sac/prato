import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { kitchenRound, kitchenStep } from './round';

const RUNS = { numRuns: 300, seed: 31_005 } as const;
const amountArb = fc.double({ min: 0, max: 20_000, noNaN: true });

describe('kitchenRound g/ml (AC5, S5)', () => {
  it('stays within max(1, 5%), never turns a positive amount into 0 and is idempotent', () => {
    fc.assert(
      fc.property(amountArb, fc.constantFrom('g' as const, 'ml' as const), (q, unit) => {
        const r = kitchenRound(q, unit);
        expect(Math.abs(r - q)).toBeLessThanOrEqual(Math.max(1, 0.05 * q) + 1e-9);
        if (q > 0) expect(r).toBeGreaterThan(0);
        expect(kitchenRound(r, unit)).toBe(r);
        expect(kitchenRound(r, unit, 'cook')).toBe(r);
      }),
      RUNS,
    );
  });

  it('is non-decreasing', () => {
    fc.assert(
      fc.property(amountArb, amountArb, (a, b) => {
        const [lo, hi] = a <= b ? [a, b] : [b, a];
        expect(kitchenRound(lo, 'g')).toBeLessThanOrEqual(kitchenRound(hi, 'g'));
      }),
      RUNS,
    );
  });

  it('uses steps of 1, 5, 10 and 25, rounding half up', () => {
    expect(kitchenRound(49.6, 'g')).toBe(50);
    expect(kitchenRound(49.4, 'g')).toBe(49);
    expect(kitchenRound(50, 'g')).toBe(50);
    expect(kitchenRound(52.5, 'g')).toBe(55);
    expect(kitchenRound(52.4, 'g')).toBe(50);
    expect(kitchenRound(249.5, 'g')).toBe(250);
    expect(kitchenRound(254.9, 'ml')).toBe(250);
    expect(kitchenRound(255, 'ml')).toBe(260);
    expect(kitchenRound(1000, 'g')).toBe(1000);
    expect(kitchenRound(1012.4, 'g')).toBe(1000);
    expect(kitchenRound(1012.5, 'g')).toBe(1025);
    expect(kitchenRound(0.2, 'g')).toBe(1);
    expect([kitchenStep(49.9), kitchenStep(50), kitchenStep(250), kitchenStep(1000)]).toEqual([
      1, 5, 10, 25,
    ]);
  });

  it('gives 0 for zero, negative and non-finite amounts', () => {
    for (const q of [0, -3, Number.NaN, Infinity]) {
      expect(kitchenRound(q, 'g')).toBe(0);
      expect(kitchenRound(q, 'unit')).toBe(0);
      expect(kitchenRound(q, 'unit', 'cook')).toBe(0);
    }
  });
});

describe('kitchenRound units (AC5, S5)', () => {
  const unitArb = fc.double({ min: 0, max: 50, noNaN: true });

  it('rounds a serving to the nearest half, at least 0.5', () => {
    fc.assert(
      fc.property(unitArb, (q) => {
        const r = kitchenRound(q, 'unit');
        if (q === 0) return;
        expect(r).toBeGreaterThanOrEqual(0.5);
        expect(Number.isInteger(r * 2)).toBe(true);
        expect(Math.abs(r - q)).toBeLessThanOrEqual(Math.max(0.25, 0.5 - q) + 1e-9);
        expect(kitchenRound(r, 'unit')).toBe(r);
      }),
      RUNS,
    );
    expect(kitchenRound(0.2, 'unit')).toBe(0.5);
    expect(kitchenRound(1.74, 'unit')).toBe(1.5);
    expect(kitchenRound(1.75, 'unit')).toBe(2);
  });

  it('rounds a cook total up: q ≤ r < q + 1', () => {
    fc.assert(
      fc.property(unitArb, (q) => {
        const r = kitchenRound(q, 'unit', 'cook');
        if (q === 0) return;
        expect(r).toBeGreaterThanOrEqual(q - 1e-9);
        // r < q + 1 (written as r - 1 < q: q + 1 rounds to 1 for subnormal q).
        if (r > 1) expect(r - 1).toBeLessThan(q);
        expect(kitchenRound(r, 'unit', 'cook')).toBe(r);
      }),
      RUNS,
    );
    expect(kitchenRound(2.1, 'unit', 'cook')).toBe(3);
    expect(kitchenRound(2, 'unit', 'cook')).toBe(2);
    // Float noise from summing servings never adds a whole unit.
    expect(kitchenRound(0.1 * 3 * 10, 'unit', 'cook')).toBe(3);
  });
});
