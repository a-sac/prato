import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DERIVED_ROUNDING, roundTo, toDerivedTarget } from './round';

const RUNS = { numRuns: 300, seed: 25_001 };
const stepArb = fc.constantFrom(DERIVED_ROUNDING.kcal, DERIVED_ROUNDING.grams);
const xArb = fc.double({ min: 0, max: 10_000, noNaN: true });

describe('roundTo (AC6)', () => {
  it('rounds half-up to the step', () => {
    expect(roundTo(2.5, 1)).toBe(3);
    expect(roundTo(2.49, 1)).toBe(2);
    expect(roundTo(12.5, 5)).toBe(15);
    expect(roundTo(12.4, 5)).toBe(10);
    expect(roundTo(0, 5)).toBe(0);
  });

  it('removes float noise before rounding', () => {
    expect(roundTo(2.4999999999999996, 1)).toBe(3);
    expect(roundTo(12.499999999999998, 5)).toBe(15);
  });

  it('uses kcal 5 and grams 1', () => {
    expect(DERIVED_ROUNDING).toEqual({ kcal: 5, grams: 1 });
  });

  it('P6 stays within half a step, is idempotent, monotone and a multiple of the step', () => {
    fc.assert(
      fc.property(stepArb, xArb, xArb, (s, a, b) => {
        const r = roundTo(a, s);
        expect(Math.abs(r - a)).toBeLessThanOrEqual(s / 2 + 1e-6);
        expect(roundTo(r, s)).toBe(r);
        expect(Number.isInteger(r / s)).toBe(true);
        if (a <= b) expect(r).toBeLessThanOrEqual(roundTo(b, s));
      }),
      RUNS,
    );
  });
});

describe('toDerivedTarget (AC6)', () => {
  it('rounds lo and hi once into a pending derived Target', () => {
    expect(toDerivedTarget({ lo: 12.5, mid: 20, hi: 27.4, partial: true }, 'kcal')).toEqual({
      min: 15,
      max: 25,
      source: 'derived',
      reviewStatus: 'pending',
      method: 'composition-v1',
    });
    expect(toDerivedTarget({ lo: 2.5, mid: 3, hi: 3.4, partial: false }, 'proteinG')).toMatchObject(
      { min: 3, max: 3 },
    );
  });

  it('P6 min never exceeds max', () => {
    fc.assert(
      fc.property(stepArb, xArb, xArb, (s, a, b) => {
        const key = s === 5 ? 'kcal' : 'fatG';
        const t = toDerivedTarget(
          { lo: Math.min(a, b), mid: (a + b) / 2, hi: Math.max(a, b), partial: false },
          key,
        );
        expect(t.min).toBeLessThanOrEqual(t.max);
      }),
      RUNS,
    );
  });
});
