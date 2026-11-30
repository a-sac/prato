import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { exchangeBand } from '../plan-rules/tolerance';
import { FIT_EPSILON, PORTION_SCALE, TRACE_PORTIONS } from './bounds';
import { fitRecipe } from './fit';
import type { RecipePortions, SlotNeeds } from './needs';

const needsOf = (need: readonly number[], pct = 0.1, unmapped = false): SlotNeeds => ({
  needs: need.map((n) => ({ need: n, band: n > 0 ? exchangeBand(n, pct) : { lo: 0, hi: 0 } })),
  unmapped,
});
const portionsOf = (p: readonly number[], unverifiedGrams = 0): RecipePortions => ({
  portions: p,
  bucketedGrams: 100,
  otherGrams: 0,
  unverifiedGrams,
  unmeasured: 0,
});

describe('fitRecipe (AC4)', () => {
  it('picks the exact scale for an exact match', () => {
    expect(fitRecipe(portionsOf([1, 0.5]), needsOf([2, 1]))).toEqual({
      ok: true,
      scale: 2,
      gaps: [],
      score: 1,
      unverified: false,
    });
  });

  it('is not ok when every scale exceeds a band', () => {
    expect(fitRecipe(portionsOf([5]), needsOf([1]))).toEqual({ ok: false });
    // A listed amount is fine, but 1 portion of an unlisted bucket is never a trace at 0.5.
    expect(fitRecipe(portionsOf([1, 0.5]), needsOf([1, 0])).ok).toBe(false);
  });

  it('ignores traces in buckets the slot does not list', () => {
    const f = fitRecipe(portionsOf([1, 0.2]), needsOf([1, 0]));
    expect(f).toMatchObject({ ok: true, scale: 1 });
    expect(fitRecipe(portionsOf([1, 0.5]), needsOf([1, 0])).ok).toBe(false); // 0.25 at scale 0.5
  });

  it('reports exact gaps below the band and scores them down', () => {
    // Protein bucket can reach 1 at most with scale 1; cereal stays below.
    const f = fitRecipe(portionsOf([0.5, 1]), needsOf([2, 1]));
    expect(f).toMatchObject({ ok: true, scale: 1 });
    if (!f.ok) throw new Error('expected a fit');
    expect(f.gaps).toEqual([{ bucket: 0, portions: exchangeBand(2, 0.1).lo - 0.5 }]);
    expect(f.score).toBeCloseTo(1 - (0.75 + 0) / 2 - 0.1);
  });

  it('breaks ties nearest to 1, then smaller', () => {
    // Nothing listed and no portions: every scale scores 1.
    expect(fitRecipe(portionsOf([0]), needsOf([0]))).toMatchObject({ ok: true, scale: 1 });
  });

  it('marks unverified fits and keeps them', () => {
    const f = fitRecipe(portionsOf([1], 50), needsOf([1]));
    expect(f).toMatchObject({ ok: true, unverified: true, score: 0.5 });
    expect(fitRecipe(portionsOf([1], 10), needsOf([1]))).toMatchObject({ unverified: false });
    expect(fitRecipe(portionsOf([1]), needsOf([1], 0.1, true))).toMatchObject({ unverified: true });
    expect(fitRecipe({ ...portionsOf([1]), unmeasured: 1 }, needsOf([1]))).toMatchObject({
      unverified: true,
      score: 0.5,
    });
    expect(fitRecipe({ ...portionsOf([0]), bucketedGrams: 0 }, needsOf([1]))).toMatchObject({
      unverified: true,
    });
  });

  const caseArb = fc.integer({ min: 1, max: 5 }).chain((n) =>
    fc.record({
      need: fc.array(
        fc.integer({ min: 0, max: 16 }).map((x) => x / 4),
        { minLength: n, maxLength: n },
      ),
      portions: fc.array(
        fc.integer({ min: 0, max: 400 }).map((x) => x / 100),
        {
          minLength: n,
          maxLength: n,
        },
      ),
      pct: fc.integer({ min: 0, max: 25 }).map((x) => x / 100),
      bump: fc.nat({ max: n - 1 }),
      by: fc.integer({ min: 1, max: 200 }).map((x) => x / 100),
    }),
  );

  it('F1: agrees with a brute-force scan of the scale grid', () => {
    fc.assert(
      fc.property(caseArb, ({ need, portions, pct, bump, by }) => {
        const needs = needsOf(need, pct);
        const over = (p: readonly number[], s: number) =>
          needs.needs.some((n, b) => {
            const x = s * (p[b] ?? 0);
            return !(n.need === 0 && x < TRACE_PORTIONS) && x > n.band.hi + FIT_EPSILON;
          });
        const f = fitRecipe(portionsOf(portions), needs);
        expect(f.ok).toBe(PORTION_SCALE.some((s) => !over(portions, s)));
        if (f.ok) {
          expect(over(portions, f.scale)).toBe(false);
          expect(f.score).toBeGreaterThanOrEqual(0);
          expect(f.score).toBeLessThanOrEqual(1);
          const expected = needs.needs.flatMap((n, b) => {
            const x = f.scale * (portions[b] ?? 0);
            return x < n.band.lo ? [{ bucket: b, portions: n.band.lo - x }] : [];
          });
          expect(f.gaps).toEqual(expected);
        } else {
          const raised = portions.map((x, b) => (b === bump ? x + by : x));
          expect(fitRecipe(portionsOf(raised), needs).ok).toBe(false);
        }
      }),
      { seed: 34, numRuns: 300 },
    );
  }, 60_000);
});
