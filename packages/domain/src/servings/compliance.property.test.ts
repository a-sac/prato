import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { CATEGORY_OF_FOOD } from '../../test/arbitraries/planner';
import { planCaseArb, RUNS } from '../../test/arbitraries/servings';
import { addDays } from '../dates';
import { exchangeBand } from '../plan-rules/tolerance';
import { TRACE_PORTIONS } from '../planner/bounds';
import type { SlotNeeds } from '../planner/needs';
import { dayCompliance, mealCompliance } from './compliance';
import { servingsForMeal } from './serve';
import { MEAL_COMPLIANCE_STATUSES } from './types';

const OPTS = { numRuns: RUNS, seed: 31_008 } as const;

const needsArb: fc.Arbitrary<SlotNeeds> = fc.record({
  needs: fc.array(
    fc
      .tuple(fc.integer({ min: 0, max: 8 }), fc.constantFrom(0, 0.1, 0.2))
      .map(([n, pct]) => ({ need: n, band: n > 0 ? exchangeBand(n, pct) : { lo: 0, hi: 0 } })),
    { maxLength: 6 },
  ),
  unmapped: fc.boolean(),
});
const servedArb = fc.array(
  fc.integer({ min: 0, max: 100 }).map((n) => n / 10),
  { minLength: 6, maxLength: 6 },
);

describe('mealCompliance (AC8)', () => {
  it('classifies each bucket against its band and the meal from its buckets', () => {
    fc.assert(
      fc.property(needsArb, servedArb, fc.boolean(), (needs, served, unverified) => {
        const c = mealCompliance(needs, served, { unverified });
        for (const b of c.buckets) {
          const n = needs.needs[b.bucket];
          if (!n) throw new Error('bucket');
          expect(b.served).toBe(served[b.bucket]);
          expect(b.need).toBe(n.need);
          const want =
            b.served < n.band.lo - 1e-9
              ? 'below'
              : b.served > n.band.hi + 1e-9
                ? 'above'
                : 'within';
          expect(b.status).toBe(want);
        }
        // Unlisted buckets show only above a trace.
        needs.needs.forEach((n, i) => {
          const listed = c.buckets.some((b) => b.bucket === i);
          expect(listed).toBe(n.need > 0 || (served[i] ?? 0) >= TRACE_PORTIONS);
        });
        const all = c.buckets.every((b) => b.status === 'within');
        expect(c.status).toBe(unverified ? 'unverified' : all ? 'within' : 'outside');
      }),
      OPTS,
    );
  });

  it('is noSlot without slot needs; a rounding slack keeps a component within', () => {
    expect(mealCompliance(null, [1])).toEqual({ status: 'noSlot', buckets: [] });
    const needs: SlotNeeds = { needs: [{ need: 1, band: { lo: 0.9, hi: 1.1 } }], unmapped: false };
    expect(mealCompliance(needs, [1.12]).status).toBe('outside');
    expect(mealCompliance(needs, [1.12], { slack: [0.05] }).status).toBe('within');
  });

  it('uses the rounded served amounts of servingsForMeal and carries `unverified` over', () => {
    fc.assert(
      fc.property(planCaseArb(), (c) => {
        const r = servingsForMeal(c.meal, c.recipe, [c.profile], CATEGORY_OF_FOOD);
        if (!r.ok) throw new Error(r.error);
        const p = r.value[0]?.private;
        if (!p) throw new Error('private');
        const fit = c.profile.serving.fit;
        if (fit === 'noSlot') expect(p.compliance).toBe('noSlot');
        else if (fit === 'unverified') {
          expect(p.compliance).toBe('unverified');
          // No components on top of portions 030 flagged as unreliable.
          expect(p.componentBuckets).toEqual([]);
        } else expect(['within', 'outside']).toContain(p.compliance);
        for (const b of p.complianceBuckets) {
          const extra = p.componentBuckets
            .filter((x) => x.bucket === b.bucket)
            .reduce((a, x) => a + x.portions, 0);
          expect(b.served).toBeCloseTo((p.portions[b.bucket] ?? 0) + extra, 9);
        }
      }),
      OPTS,
    );
  });
});

const statusArb = fc.option(fc.constantFrom(...MEAL_COMPLIANCE_STATUSES), { nil: null });
const slotArb = fc.record({
  date: fc.integer({ min: 0, max: 6 }).map((d) => addDays('2027-01-04', d)),
  meal: fc.constantFrom('lunch' as const, 'dinner' as const),
});

describe('dayCompliance (AC8, S8)', () => {
  it('counts every meal once; free meals are never scored', () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(slotArb, { selector: (m) => `${m.date}:${m.meal}`, maxLength: 14 }),
        fc.array(statusArb, { minLength: 14, maxLength: 14 }),
        fc.array(slotArb, { maxLength: 6 }),
        (slots, statuses, freeMeals) => {
          const meals = slots.map((s, i) => ({ ...s, compliance: statuses[i] ?? null }));
          const d = dayCompliance(meals, freeMeals);
          const isFree = (m: { date: string; meal: string }) =>
            freeMeals.some((f) => f.date === m.date && f.meal === m.meal);
          expect(d.within + d.outside + d.freeMeal + d.notApplicable).toBe(meals.length);
          expect(d.freeMeal).toBe(meals.filter(isFree).length);
          const scored = meals.filter((m) => !isFree(m));
          expect(d.within).toBe(scored.filter((m) => m.compliance === 'within').length);
          expect(d.outside).toBe(scored.filter((m) => m.compliance === 'outside').length);
          // No free meals: same meals, same scores.
          const none = dayCompliance(meals, []);
          expect(none.freeMeal).toBe(0);
        },
      ),
      OPTS,
    );
  });

  it('private modes are not inputs of servings (ADR-016)', () => {
    // meal, recipe, profiles, categoryOfFood: no free meals, no sick days.
    expect(servingsForMeal.length).toBe(4);
  });
});
