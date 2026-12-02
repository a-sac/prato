import fc from 'fast-check';
import type { Meal } from '../../src/context/types';
import type { PlanRulesContent } from '../../src/plan-rules/types';
import { fitRecipe } from '../../src/planner/fit';
import { planBuckets, recipePortions, slotNeeds } from '../../src/planner/needs';
import type { PlannedMeal, PlannerRecipe, Serving } from '../../src/planner/types';
import { PREF_SCALES } from '../../src/servings/bounds';
import type { CookRecipe } from '../../src/servings/cook';
import type { EaterProfile } from '../../src/servings/types';
import { CATEGORY_OF_FOOD, FOOD_IDS, PLAN, mappedPlanArb, recipe, recipeArb } from './planner';

export const RUNS = 200;

export function plannedMeal(o: Partial<PlannedMeal> = {}): PlannedMeal {
  return {
    key: '2027-01-04:lunch',
    date: '2027-01-04',
    meal: 'lunch',
    kind: 'shared',
    eaters: ['m-a', 'm-b'],
    cook: 'm-a',
    minutes: 60,
    recipeId: 'r-1',
    leftoverOf: null,
    cooksFor: ['2027-01-04:lunch'],
    why: [],
    ...o,
  };
}

/** 030's serving for a recipe and slot (`fitRecipe`), or `null` when no scale fits. */
export function serving030(
  rules: PlanRulesContent,
  recipe: PlannerRecipe,
  meal: Meal,
  key: string,
): Serving | null {
  const buckets = planBuckets(rules, CATEGORY_OF_FOOD);
  const needs = slotNeeds(rules, buckets, 'rest', meal);
  if (!needs) return { key, scale: 1, gaps: [], fit: 'noSlot', why: ['noSlot'] };
  const fit = fitRecipe(recipePortions(recipe, rules, buckets, CATEGORY_OF_FOOD), needs);
  if (!fit.ok) return null;
  return {
    key,
    scale: fit.scale,
    gaps: fit.gaps,
    fit: fit.unverified ? 'unverified' : fit.gaps.length > 0 ? 'gaps' : 'within',
    why: [],
  };
}

export const planRulesArb = fc.oneof(
  { arbitrary: fc.constant(PLAN), weight: 2 },
  { arbitrary: mappedPlanArb, weight: 1 },
);

/** A measured recipe of the synthetic plan's foods (mostly verified fits with gaps). */
const PLAN_FOODS = [
  ['f-rice', 300],
  ['f-chicken', 150],
  ['f-fish', 150],
  ['f-veg', 200],
  ['f-oil', 15],
] as const;
export const planFoodRecipeArb: fc.Arbitrary<PlannerRecipe> = fc
  .record({
    servings: fc.integer({ min: 1, max: 2 }),
    grams: fc.tuple(
      ...PLAN_FOODS.map(([, max]) =>
        fc.option(fc.integer({ min: 1, max }), { nil: undefined, freq: 2 }),
      ),
    ),
  })
  .map(({ servings, grams }) =>
    recipe('r-1', {
      servings,
      ingredients: PLAN_FOODS.flatMap(([foodId], i) => {
        const g = grams[i];
        return g === undefined ? [] : [{ key: `i-${String(i)}`, foodId, grams: g * servings }];
      }),
    }),
  );

export const avoidArb = fc.subarray(FOOD_IDS);

export interface PlanCase {
  readonly meal: PlannedMeal;
  readonly recipe: PlannerRecipe;
  readonly profile: Extract<EaterProfile, { kind: 'plan' }>;
}

/** A plan eater with 030's serving for a random recipe and meal (recipes no scale fits are skipped). */
export const planCaseArb = (memberId = 'm-a'): fc.Arbitrary<PlanCase> =>
  fc
    .record({
      rules: planRulesArb,
      recipe: fc.oneof(
        { arbitrary: recipeArb('r-1'), weight: 1 },
        { arbitrary: planFoodRecipeArb, weight: 3 },
      ),
      meal: fc.constantFrom<Meal>('lunch', 'dinner'),
      avoid: avoidArb,
    })
    .map(({ rules, recipe, meal, avoid }): PlanCase | null => {
      const m = plannedMeal({ key: `2027-01-04:${meal}`, meal, eaters: [memberId] });
      const serving = serving030(rules, recipe, meal, m.key);
      if (!serving) return null;
      const profile: PlanCase['profile'] = {
        kind: 'plan',
        memberId,
        rules,
        dayType: 'rest',
        avoid,
        serving,
      };
      return { meal: m, recipe, profile };
    })
    .filter((x): x is PlanCase => x !== null);

export const prefArb = fc.constantFrom(...PREF_SCALES);

export const noPlanProfileArb = (memberId = 'm-b'): fc.Arbitrary<EaterProfile> =>
  prefArb.map((scale) => ({ kind: 'noPlan' as const, memberId, pref: { scale } }));

export const cookRecipeArb: fc.Arbitrary<CookRecipe> = fc.record({
  servings: fc.integer({ min: 1, max: 8 }),
  ingredients: fc
    .array(
      fc.record({
        foodId: fc.option(fc.constantFrom(...FOOD_IDS), { nil: undefined }),
        qty: fc.option(
          fc.integer({ min: 1, max: 20000 }).map((n) => n / 10),
          { nil: null, freq: 6 },
        ),
        unit: fc.constantFrom('g' as const, 'ml' as const, 'unit' as const),
      }),
      { maxLength: 10 },
    )
    .map((xs) =>
      xs.map(({ foodId, ...x }, i) => ({
        key: `i-${String(i)}`,
        ...(foodId === undefined ? {} : { foodId }),
        ...x,
      })),
    ),
});

export const componentArb = fc.record({
  foodId: fc.constantFrom(...FOOD_IDS),
  qty: fc.integer({ min: 1, max: 400 }),
  unit: fc.constant('g' as const),
});

export const servedArb = fc.record({
  scale: fc.constantFrom(0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3),
  components: fc.array(componentArb, { maxLength: 3 }),
});
