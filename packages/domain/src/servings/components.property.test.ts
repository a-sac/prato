import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { CATEGORY_OF_FOOD, CONTAINS_OF_FOOD, PLAN } from '../../test/arbitraries/planner';
import { planCaseArb, RUNS, type PlanCase } from '../../test/arbitraries/servings';
import { exchangeBand } from '../plan-rules/tolerance';
import type { PlanRulesContent } from '../plan-rules/types';
import { FIT_EPSILON } from '../planner/bounds';
import { planBuckets, recipePortions, slotNeeds, type SlotNeeds } from '../planner/needs';
import { MAX_COMPONENTS } from './bounds';
import { componentAvoid, fillGaps } from './components';
import { kitchenStep } from './round';
import { servingsForMeal } from './serve';

const OPTS = { numRuns: RUNS, seed: 31_004 } as const;

function solve(c: PlanCase) {
  const { rules, serving } = c.profile;
  const buckets = planBuckets(rules, CATEGORY_OF_FOOD);
  const r = recipePortions(c.recipe, rules, buckets, CATEGORY_OF_FOOD).portions;
  const needs = slotNeeds(rules, buckets, 'rest', c.meal.meal);
  const res = servingsForMeal(c.meal, c.recipe, [c.profile], CATEGORY_OF_FOOD);
  if (!res.ok) throw new Error(res.error);
  const out = res.value[0];
  if (!out?.private) throw new Error('no private part');
  return { buckets, r, needs, s: serving.scale, household: out.household, priv: out.private };
}

/** Usable equivalents of a bucket: a food id, not avoided, positive grams. */
function usable(rules: PlanRulesContent, groups: readonly string[], avoid: readonly string[]) {
  return rules.groups
    .filter((g) => groups.includes(g.id))
    .flatMap((g) => g.equivalents)
    .filter((e) => e.foodId !== undefined && !avoid.includes(e.foodId) && e.grams > 0);
}

describe('personal components (AC4)', () => {
  it('S2 floor: a gap with a usable equivalent ends in [band.lo, band.hi + one kitchen step]', () => {
    fc.assert(
      fc.property(planCaseArb(), (c) => {
        const { buckets, r, needs, s, household, priv } = solve(c);
        if (!needs || c.profile.serving.fit === 'unverified') {
          expect(household.components).toEqual([]);
          return;
        }
        const gaps = needs.needs
          .map((n, b) => ({ b, gap: n.band.lo - s * (r[b] ?? 0), need: n.need }))
          .filter((g) => g.need > 0 && g.gap > FIT_EPSILON)
          .sort((x, y) => y.gap - x.gap || x.b - y.b);
        const top = gaps.slice(0, MAX_COMPONENTS);
        const filled = new Set(priv.componentBuckets.map((x) => x.bucket));
        // Components only in gap buckets, every top gap with a usable equivalent is filled.
        for (const b of filled) expect(top.map((g) => g.b)).toContain(b);
        for (const g of top) {
          const has = usable(c.profile.rules, buckets[g.b]?.groups ?? [], c.profile.avoid);
          expect(filled.has(g.b)).toBe(has.length > 0);
        }
        priv.componentBuckets.forEach((x, i) => {
          const n = needs.needs[x.bucket];
          const comp = household.components[i];
          if (!n || !comp) throw new Error('missing');
          const served = s * (r[x.bucket] ?? 0) + x.portions;
          const gramsPerPortion = comp.qty / x.portions;
          expect(served).toBeGreaterThanOrEqual(n.band.lo - 1e-9);
          expect(served).toBeLessThanOrEqual(
            n.band.hi + kitchenStep(comp.qty) / gramsPerPortion + 1e-9,
          );
        });
      }),
      OPTS,
    );
  });

  it('S3 bounds: ≤ 3 components, nothing avoided, scale from 030, recipe kept', () => {
    fc.assert(
      fc.property(planCaseArb(), (c) => {
        const frozen = deepFreeze(JSON.parse(JSON.stringify(c)) as PlanCase);
        const { household, priv } = solve(frozen);
        expect(household.components.length).toBeLessThanOrEqual(MAX_COMPONENTS);
        expect(priv.componentBuckets).toHaveLength(household.components.length);
        for (const x of household.components) {
          expect(c.profile.avoid).not.toContain(x.foodId);
          expect(x.unit).toBe('g');
          expect(x.qty).toBeGreaterThan(0);
        }
        expect(household.scale).toBe(c.profile.serving.scale);
        expect(frozen).toEqual(c);
      }),
      OPTS,
    );
  });

  it('S1 component grams are non-decreasing in the gap (same bucket and equivalent)', () => {
    const buckets = planBuckets(PLAN, CATEGORY_OF_FOOD);
    const needsAt = (need: number): SlotNeeds => ({
      needs: buckets.map((_, b) =>
        b === 0 ? { need, band: exchangeBand(need, 0.1) } : { need: 0, band: { lo: 0, hi: 0 } },
      ),
      unmapped: false,
    });
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 1, max: 80 }).map((n) => n / 10),
        (a, b, need) => {
          const grams = (eaten: number) =>
            fillGaps({
              rules: PLAN,
              buckets,
              needs: needsAt(need),
              portions: [eaten / 100],
              scale: 1,
              avoid: new Set(),
              recipeFoods: new Set(),
            })[0]?.grams ?? 0;
          // Less eaten means a larger gap.
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          expect(grams(hi)).toBeLessThanOrEqual(grams(lo));
        },
      ),
      OPTS,
    );
  });
});

describe('componentAvoid', () => {
  it('lists excluded foods, sensitivity hits and foods with no allergen entry (fail closed)', () => {
    const rules: PlanRulesContent = {
      ...PLAN,
      groups: [
        ...PLAN.groups,
        { id: 'x', name: 'X', equivalents: [{ food: 'Y', grams: 10, foodId: 'f-unknown' }] },
      ],
    };
    expect(
      componentAvoid(rules, { sensitivities: [], excludedFoodIds: ['f-oil'] }, CONTAINS_OF_FOOD),
    ).toEqual(['f-oil']);
    expect(
      componentAvoid(
        rules,
        { sensitivities: [{ id: 'lactose', level: 'smallOk' }], excludedFoodIds: [] },
        { ...CONTAINS_OF_FOOD, 'f-rice': ['milk'] },
      ),
    ).toEqual(['f-rice', 'f-unknown']);
    expect(
      componentAvoid(
        rules,
        { sensitivities: [{ id: 'gluten', level: 'allergy' }], excludedFoodIds: [] },
        CONTAINS_OF_FOOD,
      ),
    ).toEqual(['f-bread', 'f-unknown']);
  });
});

describe('fillGaps edge cases', () => {
  it('skips equivalents without positive finite grams and buckets the slot does not list', () => {
    const rules: PlanRulesContent = {
      ...PLAN,
      groups: PLAN.groups.map((g) =>
        g.id === 'cereais'
          ? {
              ...g,
              equivalents: [
                { food: 'Zero', grams: 0, foodId: 'f-rice' },
                { food: 'Batata', grams: 150, foodId: 'f-potato' },
              ],
            }
          : g,
      ),
    };
    const buckets = planBuckets(rules, CATEGORY_OF_FOOD);
    const needs = slotNeeds(rules, buckets, 'rest', 'lunch');
    if (!needs) throw new Error('needs');
    const out = fillGaps({
      rules,
      buckets,
      needs,
      portions: buckets.map(() => 0),
      scale: 1,
      avoid: new Set(['f-oil']),
      recipeFoods: new Set(['f-rice']),
    });
    // Cereal: 2 × 150 g potato; protein: 1 × 120 g fish (first in plan order); fat avoided.
    expect(out.map((c) => [c.foodId, c.grams])).toEqual([
      ['f-potato', 300],
      ['f-fish', 120],
    ]);
  });
});
