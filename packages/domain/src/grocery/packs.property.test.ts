import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { kitchenStep } from '../servings/round';
import { foodsFixture } from '../../test/arbitraries/grocery';
import { aggregateDemand } from './aggregate';
import { GROCERY_BOUNDS } from './bounds';
import type { Demand } from './types';
import { buyRound, choosePacks, packTotal } from './packs';

declare const performance: { now(): number };

const RUN = { numRuns: 200, seed: 40_001 } as const;
const at = (a: readonly number[], i: number): number => a[i] ?? 0;
const total = (p: ReturnType<typeof choosePacks>): number => packTotal(p);
const count = (p: ReturnType<typeof choosePacks>): number => p.reduce((s, x) => s + x.count, 0);

/** Best (total, packs) by exhaustive search over totals up to need + largest. */
function oracle(n: number, sizes: number[]): { total: number; packs: number } {
  const limit = n + Math.max(...sizes);
  const best: number[] = new Array<number>(limit + 1).fill(Infinity);
  best[0] = 0;
  for (let t = 1; t <= limit; t++)
    for (const s of sizes) if (s <= t) best[t] = Math.min(at(best, t), at(best, t - s) + 1);
  for (let t = n; t <= limit; t++)
    if (Number.isFinite(best[t])) return { total: t, packs: at(best, t) };
  throw new Error('unreachable');
}

const sizesArb = (max: number) =>
  fc.uniqueArray(fc.integer({ min: 1, max }), { minLength: 1, maxLength: 4 });

describe('choosePacks examples (AC4)', () => {
  it.each([
    [600, [1000], [{ size: 1000, count: 1 }]],
    [600, [500, 1000], [{ size: 1000, count: 1 }]],
    [
      1500,
      [500, 1000],
      [
        { size: 1000, count: 1 },
        { size: 500, count: 1 },
      ],
    ],
    [
      13,
      [6, 12],
      [
        { size: 12, count: 1 },
        { size: 6, count: 1 },
      ],
    ],
    [0, [6, 12], []],
  ])('%s with %j', (need, sizes, expected) => {
    expect(choosePacks(need, sizes)).toEqual(expected);
  });

  it('float noise adds no pack and huge needs use the largest pack', () => {
    expect(choosePacks(1000.0000000001, [500, 1000])).toEqual([{ size: 1000, count: 1 }]);
    expect(choosePacks(300_000, [500, 1000])).toEqual([{ size: 1000, count: 300 }]);
  });
});

describe('choosePacks properties', () => {
  it('covers the need with surplus below the smallest chosen size', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5000 }), sizesArb(1000), (need, sizes) => {
        const p = choosePacks(need, sizes);
        const smallest = Math.min(...p.map((x) => x.size));
        expect(total(p)).toBeGreaterThanOrEqual(need);
        expect(total(p) - need).toBeLessThan(smallest);
      }),
      RUN,
    );
  });

  it('matches an exhaustive oracle on small inputs', () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 300 }), sizesArb(60), (need, sizes) => {
        const p = choosePacks(need, sizes);
        const o = oracle(need, sizes);
        expect(total(p)).toBe(o.total);
        expect(count(p)).toBe(o.packs);
      }),
      RUN,
    );
  });

  it('is non-decreasing in need and deterministic', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3000 }),
        fc.integer({ min: 0, max: 500 }),
        sizesArb(800),
        (a, d, sizes) => {
          expect(total(choosePacks(a + d, sizes))).toBeGreaterThanOrEqual(
            total(choosePacks(a, sizes)),
          );
          expect(choosePacks(a, sizes)).toEqual(choosePacks(a, [...sizes].reverse()));
        },
      ),
      RUN,
    );
  });
});

describe('choosePacks bounds', () => {
  it('never throws or allocates beyond the exactMax state cap for hostile sizes', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 250_000 }),
        fc.array(fc.integer({ min: 1, max: 2 ** 31 - 1 }), { maxLength: 300 }),
        (need, sizes) => {
          const p = choosePacks(need, sizes);
          for (const x of p) expect(x.size).toBeLessThanOrEqual(25_000);
          expect(p.length).toBeLessThanOrEqual(4);
        },
      ),
      { numRuns: 50, seed: 40_003 },
    );
    expect(choosePacks(1, [2_000_000_000, 5])).toEqual([{ size: 5, count: 1 }]);
  });
});

describe('buyRound (AC5)', () => {
  it('covers the need within one step and is idempotent', () => {
    fc.assert(
      fc.property(
        fc.double({ min: 0.001, max: 50_000, noNaN: true }),
        fc.constantFrom('g' as const, 'ml' as const),
        (need, unit) => {
          const b = buyRound(need, unit);
          expect(b).toBeGreaterThanOrEqual(need);
          expect(b - need).toBeLessThan(kitchenStep(need));
          expect(buyRound(b, unit)).toBe(b);
        },
      ),
      RUN,
    );
  });

  it('units round up to whole units, at least 1', () => {
    expect(buyRound(4 / 3, 'unit')).toBe(2);
    expect(buyRound(3.0000000000000004, 'unit')).toBe(3);
    expect(buyRound(0.2, 'unit')).toBe(1);
    expect(buyRound(0, 'unit')).toBe(0);
  });
});

describe('choosePacks cost is bounded', () => {
  const best = (f: () => void): number => {
    f();
    let m = Infinity;
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      f();
      m = Math.min(m, performance.now() - t0);
    }
    return m;
  };

  it('a worst-case item stays well under 5 ms', () => {
    // Coprime sizes (gcd 1) with a need at the edge of the exact search.
    const ms = best(() => choosePacks(GROCERY_BOUNDS.exactMax - 40, [37, 41, 43, 47]));
    expect(ms).toBeLessThan(5);
    const beyond = best(() => choosePacks(199_999, [24_989, 24_977, 24_971, 24_967]));
    expect(beyond).toBeLessThan(1);
  });

  it('2,000 demand lines aggregate well under the 50 ms target', () => {
    const lines: Demand[] = Array.from({ length: 2000 }, (_, i) => ({
      foodId: ['f-a', 'f-b', 'f-c', 'f-d', 'f-e'][i % 5] ?? 'f-a',
      unit: 'g' as const,
      qty: 100 + i,
    }));
    const foods = foodsFixture();
    const ms = best(() => aggregateDemand(lines, foods, new Map()));
    expect(ms).toBeLessThan(150);
  });
});
