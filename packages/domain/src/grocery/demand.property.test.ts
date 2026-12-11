import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import type { CellKind, PersonalMeal, PlannedMeal } from '../planner/types';
import type { Ingredient, RecipeContent } from '../recipes/types';
import type { HouseholdServing } from '../servings/types';
import { plannedMeal } from '../../test/arbitraries/servings';
import { weekDemand, type WeekDemandInput } from './demand';
import type { Demand } from './types';

const RUN = { numRuns: 200, seed: 40_002 } as const;

function recipe(servings: number, ingredients: Ingredient[]): RecipeContent {
  return {
    v: 1,
    name: 'Synthetic',
    servings,
    meals: ['lunch'],
    totalMinutes: 30,
    activeMinutes: 10,
    effort: 'easy',
    equipment: [],
    protein: 'vegetarian',
    tags: [],
    ingredients,
    steps: ['x'],
  } as unknown as RecipeContent;
}

const RECIPES = new Map<string, RecipeContent>([
  [
    'r-1',
    recipe(2, [
      { key: 'i1', name: 'Rice', qty: 200, unit: 'g', foodId: 'f-a', gramsEach: undefined },
      { key: 'i2', name: 'Salt', qty: null, unit: 'g' },
      { key: 'i3', name: 'Egg', qty: 2, unit: 'unit', gramsEach: 60 },
    ] as Ingredient[]),
  ],
  ['r-2', recipe(1, [{ key: 'i1', name: 'Oil', qty: 30, unit: 'ml', foodId: 'f-b' }])],
]);

const sv = (mealKey: string, memberId: string, scale: number, comps = false): HouseholdServing => ({
  mealKey,
  memberId,
  scale,
  components: comps ? [{ foodId: 'f-c', qty: 50, unit: 'g' }] : [],
});

const pm = (o: Partial<PersonalMeal> = {}): PersonalMeal => ({
  key: '2027-01-04:breakfast:m-a',
  date: '2027-01-04',
  slot: 'breakfast',
  recipeId: null,
  scale: 1,
  items: [],
  gaps: [],
  fit: null,
  why: [],
  ...o,
});

const base = (o: Partial<WeekDemandInput> = {}): WeekDemandInput => ({
  from: '2027-01-04',
  meals: [],
  servings: [],
  personalMeals: [],
  recipes: RECIPES,
  ...o,
});

const sumOf = (d: readonly Demand[], foodId: string, unit: string) =>
  d.filter((x) => x.foodId === foodId && x.unit === unit).reduce((s, x) => s + (x.qty ?? 0), 0);

describe('weekDemand examples (AC9)', () => {
  it('sums the servings of a shared cell and tags use', () => {
    const r = weekDemand(
      base({
        meals: [plannedMeal()],
        servings: [sv('2027-01-04:lunch', 'm-a', 1, true), sv('2027-01-04:lunch', 'm-b', 1.5)],
      }),
    );
    expect(sumOf(r.demand, 'f-a', 'g')).toBeCloseTo((200 * 2.5) / 2);
    expect(sumOf(r.demand, 'f-c', 'g')).toBe(50);
    expect(r.demand.find((d) => d.name === 'Salt')?.qty).toBeNull();
    expect(r.demand.find((d) => d.foodId === 'f-a')?.use).toBe('r-1');
    expect(r.demand.find((d) => d.foodId === 'f-c')?.use).toBeUndefined();
    expect(r.demand.find((d) => d.name === 'Egg')?.gramsEach).toBe(60);
  });

  it('falls back to one serving per eater and omits use for individual cells', () => {
    const r = weekDemand(base({ meals: [plannedMeal({ kind: 'individual' })] }));
    expect(sumOf(r.demand, 'f-a', 'g')).toBe(200);
    expect(r.demand.every((d) => d.use === undefined)).toBe(true);
  });

  it('skips unfilled cells and counts missing recipes', () => {
    const r = weekDemand(
      base({
        meals: [
          plannedMeal({ unfilled: 'noEligibleRecipe' }),
          plannedMeal({ key: 'k2', recipeId: 'nope' }),
        ],
      }),
    );
    expect(r.demand).toEqual([]);
    expect(r.missingRecipes).toBe(1);
  });

  it('drops a leftover chain whose root is before from, keeps one from today', () => {
    const root = plannedMeal({ key: 'a', date: '2027-01-03' });
    const left = plannedMeal({ key: 'b', date: '2027-01-04', leftoverOf: 'a' });
    expect(weekDemand(base({ meals: [root, left] })).demand).toEqual([]);
    const root2 = plannedMeal({ key: 'a', date: '2027-01-04' });
    const left2 = plannedMeal({ key: 'b', date: '2027-01-05', leftoverOf: 'a' });
    expect(sumOf(weekDemand(base({ meals: [root2, left2] })).demand, 'f-a', 'g')).toBe(400);
  });

  it('a looping or broken chain uses the own date', () => {
    const a = plannedMeal({ key: 'a', date: '2027-01-05', leftoverOf: 'b' });
    const b = plannedMeal({ key: 'b', date: '2027-01-03', leftoverOf: 'a' });
    const c = plannedMeal({ key: 'c', date: '2027-01-05', leftoverOf: 'zz' });
    const r = weekDemand(base({ meals: [a, b, c] }));
    expect(sumOf(r.demand, 'f-a', 'g')).toBe(400);
  });

  it('personal meals: recipe, items with a food only, past and unfilled skipped', () => {
    const r = weekDemand(
      base({
        personalMeals: [
          pm({ recipeId: 'r-2', scale: 2 }),
          pm({
            key: 'k2',
            items: [
              { groupId: 'g', equivalent: 0, foodId: 'f-e', portions: 1, grams: 80 },
              { groupId: 'g', equivalent: 1, foodId: null, portions: 1, grams: 30 },
            ],
          }),
          pm({
            key: 'k3',
            date: '2027-01-03',
            items: [{ groupId: 'g', equivalent: 0, foodId: 'f-e', portions: 1, grams: 999 }],
          }),
          pm({ key: 'k4', unfilled: 'noEligibleRecipe', recipeId: 'r-2' }),
        ],
        servings: [{ ...sv('2027-01-04:breakfast:m-a', 'm-a', 1, true) }],
      }),
    );
    expect(sumOf(r.demand, 'f-b', 'ml')).toBe(60);
    expect(sumOf(r.demand, 'f-e', 'g')).toBe(80);
    expect(r.demand.some((d) => d.use !== undefined)).toBe(false);
    expect(sumOf(r.demand, 'f-c', 'g')).toBe(50);
    expect(r.demand).toHaveLength(3);
  });
});

describe('weekDemand properties', () => {
  const dateArb = fc.constantFrom<IsoDate[]>(
    '2027-01-03',
    '2027-01-04',
    '2027-01-05',
    '2027-01-06',
  );
  const mealsArb = fc.array(
    fc.record({
      i: fc.integer({ min: 0, max: 5 }),
      date: dateArb,
      kind: fc.constantFrom<CellKind[]>('shared', 'individual', 'lunchbox'),
      recipeId: fc.constantFrom('r-1', 'r-2', 'r-missing'),
      left: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
      scale: fc.integer({ min: 2, max: 6 }).map((n) => n / 2),
    }),
    { maxLength: 6 },
  );

  function make(
    rows: {
      i: number;
      date: IsoDate;
      kind: CellKind;
      recipeId: string;
      left: number | undefined;
      scale: number;
    }[],
    owner: (n: number) => string,
  ) {
    const seen = new Set<number>();
    const meals: PlannedMeal[] = [];
    const servings: HouseholdServing[] = [];
    for (const r of rows) {
      if (seen.has(r.i)) continue;
      seen.add(r.i);
      const key = `k${String(r.i)}`;
      meals.push(
        plannedMeal({
          key,
          date: r.date,
          kind: r.kind,
          recipeId: r.recipeId,
          leftoverOf: r.left === undefined ? null : `k${String(r.left)}`,
        }),
      );
      servings.push({
        mealKey: key,
        memberId: owner(r.i),
        scale: r.scale,
        components: [],
      });
    }
    return { meals, servings };
  }

  it('raising from never adds demand', () => {
    fc.assert(
      fc.property(mealsArb, (rows) => {
        const { meals, servings } = make(rows, () => 'm-a');
        const lo = weekDemand(base({ meals, servings, from: '2027-01-03' }));
        const hi = weekDemand(base({ meals, servings, from: '2027-01-05' }));
        for (const f of ['f-a', 'f-b']) {
          for (const u of ['g', 'ml'])
            expect(sumOf(hi.demand, f, u)).toBeLessThanOrEqual(sumOf(lo.demand, f, u) + 1e-9);
        }
        expect(hi.demand.length).toBeLessThanOrEqual(lo.demand.length);
      }),
      RUN,
    );
  });

  it('is invariant under member relabelling and ownership swaps; no marker leaks', () => {
    fc.assert(
      fc.property(mealsArb, (rows) => {
        const a = make(rows, (n) => (n % 2 ? 'm-a' : 'm-b'));
        const b = make(rows, (n) => (n % 2 ? 'm-b' : 'm-a'));
        const ra = weekDemand(base({ ...a }));
        expect(weekDemand(base({ ...b }))).toEqual(ra);
        const marked = make(rows, (n) => `§who${String(n)}`);
        const out = weekDemand(base({ ...marked }));
        expect(JSON.stringify(out)).not.toContain('§');
        expect(out.demand).toEqual(ra.demand);
        for (const d of out.demand) {
          if (d.use === undefined) continue;
          const shared = marked.meals.filter((m) => m.kind === 'shared').map((m) => m.recipeId);
          expect(shared).toContain(d.use);
        }
      }),
      RUN,
    );
  });

  it('personal meals: owner swap and markers leave the output unchanged', () => {
    const personal = (owner: string): PersonalMeal[] => [
      pm({ key: `2027-01-04:breakfast:${owner}`, recipeId: 'r-2', scale: 1.5 }),
      pm({
        key: `2027-01-05:snack:${owner}`,
        date: '2027-01-05',
        items: [{ groupId: `§g-${owner}`, equivalent: 3, foodId: 'f-e', portions: 2, grams: 40 }],
      }),
    ];
    const a = weekDemand(base({ personalMeals: personal('m-a') }));
    const b = weekDemand(base({ personalMeals: personal('§m-b') }));
    expect(b).toEqual(a);
    expect(JSON.stringify(b)).not.toContain('§');
  });
});
