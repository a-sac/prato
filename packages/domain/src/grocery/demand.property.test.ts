import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { IsoDate } from '../dates';
import type { CellKind, PersonalMeal, PlannedMeal } from '../planner/types';
import type { Ingredient, RecipeContent } from '../recipes/types';
import type { HouseholdServing } from '../servings/types';
import { plannedMeal } from '../../test/arbitraries/servings';
import { aggregateDemand } from './aggregate';
import { weekDemand, type WeekDemandInput } from './demand';
import type { Demand, GroceryFoods, ShoppingList } from './types';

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
  ['r-shared', recipe(2, [{ key: 'i1', name: 'Rice', qty: 200, unit: 'g', foodId: 'f-a' }])],
  ['r-indiv', recipe(2, [{ key: 'i1', name: 'Rice', qty: 200, unit: 'g', foodId: 'f-a' }])],
  ['r-box', recipe(2, [{ key: 'i1', name: 'Rice', qty: 200, unit: 'g', foodId: 'f-a' }])],
  ['r-personal', recipe(1, [{ key: 'i1', name: 'Oil', qty: 30, unit: 'ml', foodId: 'f-b' }])],
] as [string, RecipeContent][]);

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
  guests: [],
  ...o,
});

const FOODS: GroceryFoods = new Map([
  ['f-a', { name: 'Rice', basis: 'g', aisle: 'dryGoods' }],
  ['f-b', { name: 'Oil', basis: 'ml', aisle: 'dryGoods' }],
  ['f-c', { name: 'Beans', basis: 'g', aisle: 'dryGoods' }],
  ['f-e', { name: 'Fruit', basis: 'g', aisle: 'produce' }],
] as const);

const allLines = (l: ShoppingList) => [...l.lines, ...l.toCheck, ...l.atHome];

const sumOf = (d: readonly Demand[], foodId: string, unit: string) =>
  d.filter((x) => x.foodId === foodId && x.unit === unit).reduce((s, x) => s + (x.qty ?? 0), 0);

describe('weekDemand into aggregateDemand (AC9)', () => {
  it('shared and personal meals of two members give one line per food', () => {
    const r = weekDemand(
      base({
        meals: [plannedMeal()],
        servings: [sv('2027-01-04:lunch', 'm-a', 1), sv('2027-01-04:lunch', 'm-b', 1)],
        personalMeals: [
          pm({ key: '2027-01-04:breakfast:m-a', recipeId: 'r-shared' }),
          pm({ key: '2027-01-04:breakfast:m-b', recipeId: 'r-shared' }),
        ],
      }),
    );
    const list = aggregateDemand(r.demand, FOODS);
    const rice = list.lines.filter((l) => l.foodId === 'f-a');
    expect(rice).toHaveLength(1);
    expect(rice[0]?.need).toBeCloseTo(200 + 2 * 100);
    expect(new Set(list.lines.map((l) => l.item)).size).toBe(list.lines.length);
    expect(rice[0]?.uses).toEqual(['r-1']);
  });
});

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

  it('a leftover with a null recipeId resolves through its chain, or is counted missing', () => {
    const root = plannedMeal({ key: 'a', date: '2027-01-04' });
    const mid = plannedMeal({ key: 'b', date: '2027-01-05', recipeId: null, leftoverOf: 'a' });
    const tip = plannedMeal({ key: 'c', date: '2027-01-06', recipeId: null, leftoverOf: 'b' });
    const ok = weekDemand(base({ meals: [root, mid, tip] }));
    expect(sumOf(ok.demand, 'f-a', 'g')).toBe(600);
    expect(ok.demand.filter((d) => d.use !== undefined).every((d) => d.use === 'r-1')).toBe(true);
    expect(ok.missingRecipes).toBe(0);

    // root before from: the whole chain is dropped, even with null recipe ids
    const old = plannedMeal({ key: 'a', date: '2027-01-03' });
    expect(weekDemand(base({ meals: [old, mid, tip] }))).toEqual({ demand: [], missingRecipes: 0 });

    // loop, broken link and a root without a recipe: nothing to buy, but counted
    const l1 = plannedMeal({ key: 'x', recipeId: null, leftoverOf: 'y' });
    const l2 = plannedMeal({ key: 'y', recipeId: null, leftoverOf: 'x' });
    const brk = plannedMeal({ key: 'z', recipeId: null, leftoverOf: 'nope' });
    const noRoot = plannedMeal({ key: 'r0', recipeId: null });
    const tail = plannedMeal({ key: 't', recipeId: null, leftoverOf: 'r0' });
    const bad = weekDemand(base({ meals: [l1, l2, brk, noRoot, tail] }));
    expect(bad.demand).toEqual([]);
    expect(bad.missingRecipes).toBe(4);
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

describe('weekDemand conservation and privacy properties', () => {
  const dateArb = fc.constantFrom<IsoDate[]>(
    '2027-01-03',
    '2027-01-04',
    '2027-01-05',
    '2027-01-06',
  );
  const KIND_RECIPE: Record<CellKind, string> = {
    shared: 'r-shared',
    individual: 'r-indiv',
    lunchbox: 'r-box',
  };
  const scaleArb = fc.integer({ min: 2, max: 6 }).map((n) => n / 2);
  const chainArb = fc.record({
    date: dateArb,
    kind: fc.constantFrom<CellKind[]>('shared', 'individual', 'lunchbox'),
    missing: fc.boolean(),
    scale: scaleArb,
    leftovers: fc.array(
      fc.record({
        date: dateArb,
        parent: fc.nat(10),
        nullRecipe: fc.boolean(),
        scale: scaleArb,
      }),
      { maxLength: 3 },
    ),
  });
  const personalArb = fc.array(
    fc.record({
      date: dateArb,
      recipe: fc.boolean(),
      scale: scaleArb,
      grams: fc.option(fc.integer({ min: 1, max: 500 }), { nil: undefined }),
      withFood: fc.boolean(),
    }),
    { maxLength: 4 },
  );
  interface PersonalRow {
    date: IsoDate;
    recipe: boolean;
    scale: number;
    grams: number | undefined;
    withFood: boolean;
  }
  type Chain = typeof chainArb extends fc.Arbitrary<infer T> ? T : never;

  interface Built {
    input: WeekDemandInput;
    expectedRice: number;
    expectedOil: number;
    expectedGrams: number;
    expectedMissing: number;
  }

  function build(chains: Chain[], personal: PersonalRow[], from: IsoDate, mark: string): Built {
    const meals: PlannedMeal[] = [];
    const servings: HouseholdServing[] = [];
    let expectedRice = 0;
    let expectedMissing = 0;
    chains.forEach((c, ci) => {
      const recipeId = c.missing ? 'r-missing' : KIND_RECIPE[c.kind];
      const members: PlannedMeal[] = [];
      const cells: { m: PlannedMeal; scale: number }[] = [];
      const root = plannedMeal({
        key: `${mark}c${String(ci)}:0`,
        date: c.date,
        kind: c.kind,
        recipeId,
        eaters: [`${mark}m-a`],
        cook: `${mark}m-a`,
        cooksFor: [`${mark}g`],
      });
      members.push(root);
      cells.push({ m: root, scale: c.scale });
      c.leftovers.forEach((l, li) => {
        const parent = members[l.parent % members.length] ?? root;
        const m = plannedMeal({
          key: `${mark}c${String(ci)}:${String(li + 1)}`,
          date: l.date,
          kind: c.kind,
          recipeId: l.nullRecipe ? null : recipeId,
          leftoverOf: parent.key,
          eaters: [`${mark}m-b`],
        });
        members.push(m);
        cells.push({ m, scale: l.scale });
      });
      for (const { m, scale } of cells) {
        meals.push(m);
        servings.push({ mealKey: m.key, memberId: `${mark}m-a`, scale, components: [] });
        if (c.date < from) continue;
        if (c.missing) expectedMissing += 1;
        else expectedRice += (200 * scale) / 2;
      }
    });
    const personalMeals: PersonalMeal[] = [];
    let expectedOil = 0;
    let expectedGrams = 0;
    personal.forEach((p, i) => {
      const key = `${p.date}:snack:${mark}m-a${String(i)}`;
      personalMeals.push(
        pm({
          key,
          date: p.date,
          recipeId: p.recipe ? 'r-personal' : null,
          scale: p.scale,
          items:
            p.grams === undefined
              ? []
              : [
                  {
                    groupId: `${mark}grp`,
                    equivalent: 0,
                    foodId: p.withFood ? 'f-e' : null,
                    portions: 1,
                    grams: p.grams,
                  },
                ],
        }),
      );
      if (p.date < from) return;
      if (p.recipe) expectedOil += 30 * p.scale;
      if (p.grams !== undefined && p.withFood) expectedGrams += p.grams;
    });
    return {
      input: base({ from, meals, servings, personalMeals }),
      expectedRice,
      expectedOil,
      expectedGrams,
      expectedMissing,
    };
  }
  const scenario = fc.tuple(
    fc.array(chainArb, { maxLength: 4 }),
    personalArb,
    fc.constantFrom<IsoDate[]>('2027-01-03', '2027-01-04', '2027-01-05'),
  );

  it('demand per food and unit equals the independent sum over counted meals', () => {
    fc.assert(
      fc.property(scenario, ([chains, personal, from]) => {
        const b = build(chains, personal, from, '');
        const r = weekDemand(b.input);
        expect(sumOf(r.demand, 'f-a', 'g')).toBeCloseTo(b.expectedRice, 6);
        expect(sumOf(r.demand, 'f-b', 'ml')).toBeCloseTo(b.expectedOil, 6);
        expect(sumOf(r.demand, 'f-e', 'g')).toBeCloseTo(b.expectedGrams, 6);
        expect(r.missingRecipes).toBe(b.expectedMissing);
      }),
      RUN,
    );
  });

  it('a chain whose root is before from contributes nothing, whatever its leftovers', () => {
    fc.assert(
      fc.property(fc.array(chainArb, { maxLength: 4 }), (chains) => {
        const old = chains.map((c) => ({ ...c, date: '2027-01-03' }));
        const r = weekDemand(build(old, [], '2027-01-04', '').input);
        expect(r).toEqual({ demand: [], missingRecipes: 0 });
      }),
      RUN,
    );
  });

  it('markers in keys, eaters, groups and members never leak; use comes only from shared cells', () => {
    fc.assert(
      fc.property(scenario, ([chains, personal, from]) => {
        const plain = weekDemand(build(chains, personal, from, '').input);
        const marked = weekDemand(build(chains, personal, from, '§').input);
        expect(JSON.stringify(marked)).not.toContain('§');
        expect(marked).toEqual(plain);
        for (const d of marked.demand) {
          if (d.use !== undefined) expect(d.use).toBe('r-shared');
          if (d.foodId === 'f-b' || d.foodId === 'f-e') expect(d.use).toBeUndefined();
        }
      }),
      RUN,
    );
  });

  it('the final list holds no marker and uses only shared recipes, whatever the ownership', () => {
    fc.assert(
      fc.property(scenario, ([chains, personal, from]) => {
        const plain = aggregateDemand(
          weekDemand(build(chains, personal, from, '').input).demand,
          FOODS,
        );
        const marked = aggregateDemand(
          weekDemand(build(chains, personal, from, '§').input).demand,
          FOODS,
        );
        expect(JSON.stringify(marked)).not.toContain('§');
        expect(marked).toEqual(plain);
        for (const line of allLines(marked)) {
          for (const u of line.uses) expect(u).toBe('r-shared');
        }
      }),
      RUN,
    );
  });
});
