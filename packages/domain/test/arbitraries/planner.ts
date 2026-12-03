import fc from 'fast-check';
import { resolveWeek } from '../../src/context/resolve';
import { EQUIPMENT, type DayContext, type MealContext } from '../../src/context/types';
import { addDays } from '../../src/dates';
import type { ExchangeCategory } from '../../src/foods/types';
import type { PlanRulesContent } from '../../src/plan-rules/types';
import { mealCells } from '../../src/planner/cells';
import {
  PERSONAL_SLOTS,
  type CheckedMeal,
  type Eater,
  type PlannerInput,
  type PlannerRecipe,
} from '../../src/planner/types';
import { RECIPE_PROTEINS } from '../../src/recipes/types';
import { SENSITIVITIES, SENSITIVITY_LEVELS, type Sensitivity } from '../../src/sensitivities';
import { validHouseholdArb } from './context';
import { validPlanArb } from './plan-rules';

/** Synthetic: a Monday. */
export const START = '2027-01-04';
export const MEMBERS = ['m-a', 'm-b'] as const;

/** Synthetic food ids and their 021 categories. */
export const CATEGORY_OF_FOOD: Readonly<Record<string, ExchangeCategory>> = {
  'f-rice': 'cereals-tubers',
  'f-bread': 'cereals-tubers',
  'f-potato': 'cereals-tubers',
  'f-fish': 'meat-fish-eggs',
  'f-chicken': 'meat-fish-eggs',
  'f-egg': 'meat-fish-eggs',
  'f-beans': 'legumes',
  'f-apple': 'fruit',
  'f-veg': 'vegetables',
  'f-oil': 'fats-oils',
  'f-cheese': 'dairy',
  'f-salt': 'other',
};
export const FOOD_IDS = Object.keys(CATEGORY_OF_FOOD);

/** Synthetic allergen map (026's shape); `f-unknown` is deliberately missing (fail closed). */
export const CONTAINS_OF_FOOD: Readonly<Record<string, readonly Sensitivity[]>> = {
  'f-rice': [],
  'f-bread': ['gluten'],
  'f-potato': [],
  'f-fish': ['fish'],
  'f-chicken': [],
  'f-egg': ['eggs'],
  'f-beans': [],
  'f-apple': [],
  'f-veg': [],
  'f-oil': [],
  'f-cheese': ['milk'],
  'f-salt': [],
};

/** Hand-written synthetic plan with mapped equivalents. Lunch: 2 cereal + 1 protein; dinner: 1 protein + 1 veg. */
export const PLAN: PlanRulesContent = {
  groups: [
    {
      id: 'cereais',
      name: 'Cereais',
      equivalents: [
        { food: 'Arroz', grams: 100, foodId: 'f-rice' },
        { food: 'Pão', grams: 50, foodId: 'f-bread' },
        { food: 'Batata', grams: 150, foodId: 'f-potato' },
      ],
    },
    {
      id: 'proteina',
      name: 'Proteína',
      equivalents: [
        { food: 'Peixe', grams: 120, foodId: 'f-fish' },
        { food: 'Frango', grams: 100, foodId: 'f-chicken' },
      ],
    },
    { id: 'ovos', name: 'Ovos', equivalents: [{ food: 'Ovo', grams: 55, foodId: 'f-egg' }] },
    {
      id: 'horticolas',
      name: 'Hortícolas',
      equivalents: [{ food: 'Legumes', grams: 150, foodId: 'f-veg' }],
    },
    {
      id: 'gordura',
      name: 'Gordura',
      equivalents: [{ food: 'Azeite', grams: 10, foodId: 'f-oil' }],
    },
    { id: 'sem-mapa', name: 'Sem mapa', equivalents: [{ food: 'Coisa', grams: 30 }] },
  ],
  slots: [
    {
      kind: 'lunch',
      dayTypes: ['rest', 'training'],
      exchanges: [
        { groupId: 'cereais', portions: 2 },
        { groupId: 'proteina', portions: 1 },
        { groupId: 'gordura', portions: 1 },
      ],
    },
    {
      kind: 'dinner',
      dayTypes: ['rest'],
      exchanges: [
        { groupId: 'proteina', portions: 1 },
        { groupId: 'horticolas', portions: 1 },
      ],
    },
  ],
  daily: { rest: {} },
  rules: [
    {
      kind: 'count',
      id: 'massa-dia',
      subject: { type: 'tag', id: 'pasta' },
      per: 'day',
      max: 1,
      text: 'Massa no máximo 1 vez por dia',
    },
    {
      kind: 'count',
      id: 'fritos-semana',
      subject: { type: 'tag', id: 'fried' },
      per: 'week',
      max: 1,
      text: 'Fritos no máximo 1 vez por semana',
    },
  ],
  tolerance: { pct: 0.1 },
};

export function recipe(id: string, o: Partial<PlannerRecipe> = {}): PlannerRecipe {
  return {
    id,
    known: true,
    meals: ['lunch', 'dinner'],
    totalMinutes: 15,
    activeMinutes: 10,
    equipment: [],
    contains: [],
    tags: ['packable'],
    protein: 'fish',
    servings: 2,
    // Per serving: 2 cereal, 1 protein, 1 fat portion: an exact lunch for PLAN.
    ingredients: [
      { key: 'a', foodId: 'f-rice', grams: 400 },
      { key: 'b', foodId: 'f-fish', grams: 240 },
      { key: 'c', foodId: 'f-oil', grams: 20 },
    ],
    ...o,
  };
}

export function eater(memberId: string, o: Partial<Eater> = {}): Eater {
  return {
    memberId,
    rules: null,
    dayTypes: ['rest', 'rest', 'rest', 'rest', 'rest', 'rest', 'rest'],
    sensitivities: [],
    avoidTags: [],
    blocked: [],
    excludedFoodIds: [],
    smallOkWeeklyCap: null,
    personalSlots: null,
    ...o,
  };
}

const mealCtx = (diners: readonly string[], o: Partial<MealContext> = {}): MealContext => ({
  attendance: {},
  diners,
  lunchboxes: [],
  out: [],
  cook: diners[0] ?? null,
  minutes: diners.length > 0 ? 60 : 0,
  quick: false,
  ...o,
});

/** Seven days, everyone home for both meals with 60 minutes, unless `f` overrides a day. */
export function days(
  members: readonly string[] = MEMBERS,
  f: (i: number) => Partial<Record<'lunch' | 'dinner', Partial<MealContext>>> = () => ({}),
): DayContext[] {
  return Array.from({ length: 7 }, (_, i) => {
    const o = f(i);
    return {
      date: addDays(START, i),
      weekday: i as DayContext['weekday'],
      holiday: false,
      away: false,
      meals: {
        lunch: mealCtx(o.lunch?.diners ?? members, o.lunch),
        dinner: mealCtx(o.dinner?.diners ?? members, o.dinner),
      },
    };
  });
}

export function input(o: Partial<PlannerInput> = {}): PlannerInput {
  return {
    start: START,
    days: days(),
    household: {
      equipment: ['oven', 'microwave'],
      rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
    },
    eaters: [eater('m-a', { rules: PLAN }), eater('m-b')],
    recipes: [recipe('r-001')],
    categoryOfFood: CATEGORY_OF_FOOD,
    containsOfFood: CONTAINS_OF_FOOD,
    seed: 1,
    novelty: { maxNew: 2 },
    recent: [],
    affinity: {},
    fixed: [],
    ...o,
  };
}

/** Every cell filled with `recipeId`, no leftovers. */
export function weekOf(inp: PlannerInput, recipeId: string | null): CheckedMeal[] {
  return mealCells(inp.days).map((c) => ({
    key: c.key,
    date: c.date,
    meal: c.meal,
    kind: c.kind,
    eaters: c.eaters,
    recipeId,
    leftoverOf: null,
  }));
}

/** Lunches `r-001` (exact lunch for PLAN), dinners `r-002` (exact dinner). */
export function validCase(o: Partial<PlannerInput> = {}): {
  inp: PlannerInput;
  week: CheckedMeal[];
} {
  const inp = input({
    recipes: [
      recipe('r-001', { equipment: ['oven'] }),
      recipe('r-002', {
        servings: 1,
        ingredients: [
          { key: 'a', foodId: 'f-fish', grams: 120 },
          { key: 'b', foodId: 'f-veg', grams: 150 },
        ],
      }),
    ],
    eaters: [
      eater('m-a', { rules: PLAN }),
      eater('m-b', { sensitivities: [{ id: 'milk', level: 'allergy' }], blocked: ['r-009'] }),
    ],
    ...o,
  });
  const week = weekOf(inp, null).map((m) => ({
    ...m,
    recipeId: m.meal === 'lunch' ? 'r-001' : 'r-002',
  }));
  return { inp, week };
}

// ---- Arbitraries ----

/** A 020-valid plan whose equivalents are mapped to synthetic foods (some left unmapped). */
export const mappedPlanArb: fc.Arbitrary<PlanRulesContent> = validPlanArb.chain((plan) =>
  fc
    .array(fc.option(fc.constantFrom(...FOOD_IDS), { freq: 6, nil: undefined }), {
      minLength: 60,
      maxLength: 60,
    })
    .map((ids) => {
      let k = 0;
      return {
        ...plan,
        groups: plan.groups.map((g) => ({
          ...g,
          equivalents: g.equivalents.map((e) => {
            const id = ids[k++ % ids.length];
            return id === undefined ? e : { ...e, foodId: id };
          }),
        })),
      };
    }),
);

export const ingredientsArb = fc.array(
  fc.record(
    {
      foodId: fc.constantFrom(...FOOD_IDS, 'f-unknown'),
      grams: fc.integer({ min: 0, max: 50000 }).map((n) => n / 10),
    },
    { requiredKeys: ['grams'] },
  ),
  { maxLength: 10 },
);

export const recipeArb = (id: string): fc.Arbitrary<PlannerRecipe> =>
  fc
    .record({
      known: fc.boolean(),
      meals: fc.subarray(['lunch', 'dinner'] as const, { minLength: 1 }),
      totalMinutes: fc.integer({ min: 0, max: 90 }),
      equipment: fc.subarray([...EQUIPMENT], { maxLength: 2 }),
      contains: fc.subarray([...SENSITIVITIES], { maxLength: 3 }),
      tags: fc.subarray(['packable', 'pasta', 'fried', 'soup', 'breakfast', 'snack'], {}),
      protein: fc.constantFrom(...RECIPE_PROTEINS),
      servings: fc.integer({ min: 1, max: 6 }),
      ingredients: ingredientsArb,
    })
    .map((r) => ({
      id,
      ...r,
      activeMinutes: r.totalMinutes,
      ingredients: r.ingredients.map((x, i) => ({ key: `i-${String(i)}`, ...x })),
    }));

export const eaterArb = (memberId: string): fc.Arbitrary<Eater> =>
  fc.record({
    memberId: fc.constant(memberId),
    rules: fc.option(fc.oneof(fc.constant(PLAN), mappedPlanArb), { nil: null }),
    dayTypes: fc.array(fc.constantFrom('rest', 'training' as const), {
      minLength: 7,
      maxLength: 7,
    }),
    sensitivities: fc
      .uniqueArray(fc.constantFrom(...SENSITIVITIES), { maxLength: 3 })
      .chain((ids) =>
        fc.tuple(
          ...ids.map((id) =>
            fc.record({ id: fc.constant(id), level: fc.constantFrom(...SENSITIVITY_LEVELS) }),
          ),
        ),
      ),
    avoidTags: fc.subarray(['soup', 'fried']),
    blocked: fc.subarray(['r-000', 'r-001', 'r-002', 'r-003']),
    excludedFoodIds: fc.subarray(['f-cheese', 'f-fish', 'f-unknown'], { maxLength: 2 }),
    smallOkWeeklyCap: fc.option(fc.integer({ min: 0, max: 7 }), { nil: null }),
    personalSlots: fc.option(fc.subarray([...PERSONAL_SLOTS]), { nil: null }),
  });

/** A valid `PlannerInput` whose days come from 029's `resolveWeek` on a valid household. */
export const plannerInputArb: fc.Arbitrary<PlannerInput> = fc
  .constantFrom<readonly string[]>(['m-a'], ['m-a', 'm-b'])
  .chain((members) =>
    fc.record({
      household: validHouseholdArb(members),
      eaters: fc.tuple(...members.map(eaterArb)),
      recipes: fc
        .integer({ min: 0, max: 8 })
        .chain((n) =>
          fc.tuple(
            ...Array.from({ length: n }, (_, i) => recipeArb(`r-${String(i).padStart(3, '0')}`)),
          ),
        ),
      seed: fc.integer({ min: 0, max: 0xffffffff }),
      maxNew: fc.integer({ min: 0, max: 7 }),
    }),
  )
  .map(({ household, eaters, recipes, seed, maxNew }) => {
    const members = eaters.map((e) => e.memberId);
    return {
      start: START,
      days: resolveWeek({ household, memberIds: members, start: START }).days,
      household: { equipment: household.equipment, rhythm: household.rhythm },
      eaters,
      recipes,
      categoryOfFood: CATEGORY_OF_FOOD,
      containsOfFood: CONTAINS_OF_FOOD,
      seed,
      novelty: { maxNew },
      recent: [],
      affinity: {},
      fixed: [],
    };
  });
