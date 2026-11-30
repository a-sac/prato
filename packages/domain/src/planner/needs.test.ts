import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { PlanRulesContent } from '../plan-rules/types';
import {
  CATEGORY_OF_FOOD,
  ingredientsArb,
  mappedPlanArb,
  PLAN,
  recipe,
} from '../../test/arbitraries/planner';
import { fitRecipe } from './fit';
import { categoryOf, planBuckets, recipePortions, slotNeeds } from './needs';

const sum = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0);
const close = (a: number, b: number) =>
  Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));

describe('planBuckets (AC2)', () => {
  it('maps each group to its categories and merges groups that share one', () => {
    expect(planBuckets(PLAN, CATEGORY_OF_FOOD)).toEqual([
      { groups: ['cereais'], categories: ['cereals-tubers'] },
      { groups: ['proteina', 'ovos'], categories: ['meat-fish-eggs'] },
      { groups: ['horticolas'], categories: ['vegetables'] },
      { groups: ['gordura'], categories: ['fats-oils'] },
    ]);
  });

  it('merges transitively (union-find) in order of the first group', () => {
    const plan: PlanRulesContent = {
      ...PLAN,
      groups: [
        { id: 'a', name: 'A', equivalents: [{ food: 'x', grams: 10, foodId: 'f-apple' }] },
        { id: 'b', name: 'B', equivalents: [{ food: 'x', grams: 10, foodId: 'f-rice' }] },
        {
          id: 'c',
          name: 'C',
          equivalents: [
            { food: 'x', grams: 10, foodId: 'f-bread' },
            { food: 'y', grams: 10, foodId: 'f-apple' },
            { food: 'z', grams: 10, foodId: 'f-salt' },
          ],
        },
        { id: 'd', name: 'D', equivalents: [{ food: 'x', grams: 10, foodId: 'constructor' }] },
      ],
    };
    expect(planBuckets(plan, CATEGORY_OF_FOOD)).toEqual([
      { groups: ['a', 'b', 'c'], categories: ['cereals-tubers', 'fruit'] },
    ]);
    expect(categoryOf(CATEGORY_OF_FOOD, 'constructor')).toBeUndefined();
  });
});

describe('slotNeeds (AC2)', () => {
  const buckets = planBuckets(PLAN, CATEGORY_OF_FOOD);

  it('sums portions per bucket with the tolerance band and 0 for unlisted buckets', () => {
    const n = slotNeeds(PLAN, buckets, 'rest', 'lunch');
    expect(n?.unmapped).toBe(false);
    expect(n?.needs.map((x) => x.need)).toEqual([2, 1, 0, 1]);
    expect(n?.needs[0]?.band.lo).toBeCloseTo(1.8);
    expect(n?.needs[0]?.band.hi).toBeCloseTo(2.2);
    expect(n?.needs[2]?.band).toEqual({ lo: 0, hi: 0 });
  });

  it('is null when that day type has no such slot (noSlot)', () => {
    expect(slotNeeds(PLAN, buckets, 'training', 'dinner')).toBeNull();
  });

  it('flags a slot group with no mapped equivalent', () => {
    const plan: PlanRulesContent = {
      ...PLAN,
      slots: [
        { kind: 'lunch', dayTypes: ['rest'], exchanges: [{ groupId: 'sem-mapa', portions: 1 }] },
      ],
    };
    expect(slotNeeds(plan, buckets, 'rest', 'lunch')).toEqual({
      needs: buckets.map(() => ({ need: 0, band: { lo: 0, hi: 0 } })),
      unmapped: true,
    });
  });

  it('N1: buckets partition the mapped categories and needs sum the mapped portions', () => {
    fc.assert(
      fc.property(mappedPlanArb, (plan) => {
        const bs = planBuckets(plan, CATEGORY_OF_FOOD);
        const cats = bs.flatMap((b) => b.categories);
        expect(new Set(cats).size).toBe(cats.length);
        const mapped = new Set(
          plan.groups.flatMap((g) =>
            g.equivalents.flatMap((e) => {
              const c = e.foodId === undefined ? undefined : CATEGORY_OF_FOOD[e.foodId];
              return c === undefined || c === 'other' ? [] : [c];
            }),
          ),
        );
        expect(new Set(cats)).toEqual(mapped);
        const groups = bs.flatMap((b) => b.groups);
        expect(new Set(groups).size).toBe(groups.length);
        for (const dt of ['rest', 'training'] as const) {
          for (const s of plan.slots.filter((x) => x.dayTypes.includes(dt))) {
            const n = slotNeeds(plan, bs, dt, s.kind);
            const expected = sum(
              s.exchanges.filter((e) => groups.includes(e.groupId)).map((e) => e.portions),
            );
            expect(close(sum(n?.needs.map((x) => x.need) ?? []), expected)).toBe(true);
            expect(n?.unmapped).toBe(s.exchanges.some((e) => !groups.includes(e.groupId)));
            if (plan.tolerance?.pct === 0) {
              for (const x of n?.needs ?? []) expect(x.band).toEqual({ lo: x.need, hi: x.need });
            }
          }
        }
      }),
      { seed: 32, numRuns: 200 },
    );
  }, 60_000);
});

describe('recipePortions (AC3)', () => {
  const buckets = planBuckets(PLAN, CATEGORY_OF_FOOD);

  it('counts equivalents exactly, other categories by median grams, ignores other, keeps the rest unverified', () => {
    const r = recipe('r-001', {
      servings: 2,
      ingredients: [
        { key: 'a', foodId: 'f-rice', grams: 400 }, // 2 × 100 g → 2 per serving
        { key: 'b', foodId: 'f-chicken', grams: 200 }, // equivalent of proteina: 1
        { key: 'c', foodId: 'f-egg', grams: 110 }, // equivalent of ovos (same bucket): 1
        { key: 'd', foodId: 'f-salt', grams: 4 }, // other: ignored
        { key: 'e', grams: 30 }, // no foodId
        { key: 'f', foodId: 'f-apple', grams: 40 }, // fruit has no bucket
        { key: 'g', foodId: 'f-unknown', grams: 10 }, // unknown food
        { key: 'h', foodId: 'f-veg' }, // no grams: unmeasured
        { key: 'i', foodId: 'f-salt' }, // other without grams: ignored
        { key: 'j' }, // no food, no grams: ignored
      ],
    });
    const p = recipePortions(r, PLAN, buckets, CATEGORY_OF_FOOD);
    expect(p.portions).toEqual([2, 2, 0, 0]);
    expect(p.bucketedGrams).toBe(355);
    expect(p.otherGrams).toBe(2);
    expect(p.unverifiedGrams).toBe(40);
    expect(p.unmeasured).toBe(1);
  });

  it('S2: a dish whose foods have no grams is never a verified fit (rice + fish probe)', () => {
    const probe = recipe('r-001', {
      ingredients: [
        { key: 'a', foodId: 'f-rice' },
        { key: 'b', foodId: 'f-fish' },
      ],
    });
    const p = recipePortions(probe, PLAN, buckets, CATEGORY_OF_FOOD);
    expect(p).toMatchObject({ portions: [0, 0, 0, 0], unmeasured: 2 });
    const lunch = slotNeeds(PLAN, buckets, 'rest', 'lunch');
    if (!lunch) throw new Error('expected a lunch slot');
    expect(fitRecipe(p, lunch)).toMatchObject({ ok: true, unverified: true });
    // One measured food plus one unmeasured: still unverified.
    const half = recipe('r-001', {
      ingredients: [
        { key: 'a', foodId: 'f-rice', grams: 400 },
        { key: 'b', foodId: 'f-fish' },
      ],
    });
    expect(fitRecipe(recipePortions(half, PLAN, buckets, CATEGORY_OF_FOOD), lunch)).toMatchObject({
      unverified: true,
    });
    // No mass at all (only seasoning without grams) is unverified too.
    const empty = recipe('r-001', { ingredients: [{ key: 'a', foodId: 'f-salt' }] });
    const e = recipePortions(empty, PLAN, buckets, CATEGORY_OF_FOOD);
    expect(e.unmeasured).toBe(0);
    expect(fitRecipe(e, lunch)).toMatchObject({ ok: true, unverified: true });
  });

  it('uses the median equivalent grams of the bucket for non-equivalent foods', () => {
    const plan: PlanRulesContent = {
      ...PLAN,
      groups: PLAN.groups.map((g) =>
        g.id === 'cereais'
          ? { ...g, equivalents: g.equivalents.filter((e) => e.foodId !== 'f-potato') }
          : g,
      ),
    };
    const bs = planBuckets(plan, CATEGORY_OF_FOOD);
    // Cereal equivalents are 100 g and 50 g: median 75 g.
    const p = recipePortions(
      recipe('r-001', { servings: 1, ingredients: [{ key: 'a', foodId: 'f-potato', grams: 150 }] }),
      plan,
      bs,
      CATEGORY_OF_FOOD,
    );
    expect(p.portions[0]).toBe(2);
    // Three equivalents (100, 50, 150): median 100 g.
    const q = recipePortions(
      recipe('r-001', { servings: 1, ingredients: [{ key: 'a', foodId: 'f-potato', grams: 150 }] }),
      PLAN,
      buckets,
      CATEGORY_OF_FOOD,
    );
    expect(q.portions[0]).toBe(1);
  });

  it('R1: linear in grams and 1/servings; equivalents exact; other never counts; grams conserved', () => {
    fc.assert(
      fc.property(
        mappedPlanArb,
        ingredientsArb,
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 2, max: 4 }),
        (plan, raw, servings, k) => {
          const bs = planBuckets(plan, CATEGORY_OF_FOOD);
          const ingredients = raw.map((x, i) => ({ key: `i${String(i)}`, ...x }));
          const r = recipe('r-001', { servings, ingredients });
          const p = recipePortions(r, plan, bs, CATEGORY_OF_FOOD);
          const total = sum(ingredients.map((x) => x.grams));
          expect(close(p.bucketedGrams + p.otherGrams + p.unverifiedGrams, total / servings)).toBe(
            true,
          );

          const scaled = recipePortions(
            recipe('r-001', {
              servings,
              ingredients: ingredients.map((x) => ({ ...x, grams: x.grams * k })),
            }),
            plan,
            bs,
            CATEGORY_OF_FOOD,
          );
          p.portions.forEach((v, b) => {
            expect(close(scaled.portions[b] ?? 0, v * k)).toBe(true);
          });
          const more = recipePortions(
            recipe('r-001', { servings: servings * k, ingredients }),
            plan,
            bs,
            CATEGORY_OF_FOOD,
          );
          p.portions.forEach((v, b) => {
            expect(close((more.portions[b] ?? 0) * k, v)).toBe(true);
          });

          const withSalt = recipePortions(
            recipe('r-001', {
              servings,
              ingredients: [...ingredients, { key: 'salt', foodId: 'f-salt', grams: 999 }],
            }),
            plan,
            bs,
            CATEGORY_OF_FOOD,
          );
          expect(withSalt.portions).toEqual(p.portions);

          // An ingredient equal to a bucketed equivalent adds exactly grams / servings / equivalent grams.
          const g = plan.groups.find((x) => bs.some((b) => b.groups.includes(x.id)));
          const eq = g?.equivalents.find(
            (e) =>
              e.foodId !== undefined &&
              CATEGORY_OF_FOOD[e.foodId] !== 'other' &&
              // first group in plan order with this food
              plan.groups.find((x) => x.equivalents.some((y) => y.foodId === e.foodId))?.id ===
                g.id,
          );
          if (g && eq?.foodId !== undefined) {
            const b = bs.findIndex((x) => x.groups.includes(g.id));
            const plus = recipePortions(
              recipe('r-001', {
                servings,
                ingredients: [...ingredients, { key: 'eq', foodId: eq.foodId, grams: 100 }],
              }),
              plan,
              bs,
              CATEGORY_OF_FOOD,
            );
            expect(
              close((plus.portions[b] ?? 0) - (p.portions[b] ?? 0), 100 / servings / eq.grams),
            ).toBe(true);
          }
        },
      ),
      { seed: 33, numRuns: 200 },
    );
  }, 60_000);
});
