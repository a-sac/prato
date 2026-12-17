import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CATEGORY_OF_FOOD,
  CONTAINS_OF_FOOD,
  days,
  ingredientsArb,
  mappedPlanArb,
  PLAN,
  plannerInputArb,
  recipeArb,
  START,
} from '../../test/arbitraries/planner';
import {
  asValid,
  BANK_IDS,
  denseCapPrefsArb,
  foodPrefsArb,
  HOUSE_IDS,
  REFS,
  SMALL_OK_POOL,
} from '../../test/arbitraries/prefs';
import { EQUIPMENT } from '../context/types';
import { PERSONAL_LIMITS, SMALL_OK_WEEKLY_CAP_DEFAULT } from '../planner/bounds';
import { mealCells } from '../planner/cells';
import { isWeekValid } from '../planner/check';
import { eligible, prepareEaters } from '../planner/eligible';
import { generateWeek } from '../planner/generate';
import { checkAll } from '../planner/personal';
import type {
  CheckedMeal,
  MealCell,
  PersonalMeal,
  PlannerInput,
  PlannerRecipe,
  WeekPlanDraft,
} from '../planner/types';
import { validatePlannerInput } from '../planner/validate';
import { bankRef } from '../recipes/pool';
import { RECIPE_PROTEINS } from '../recipes/types';
import { matchedBy, SENSITIVITIES, SENSITIVITY_LEVELS, type Sensitivity } from '../sensitivities';
import { componentAvoid } from '../servings/components';
import { defaultEater } from '../week/input';
import { blockedOf, eaterFromPrefs } from './eater';
import { affinityOf } from './taste';
import type { FoodPrefs, ValidFoodPrefs } from './types';
import { defaultFoodPrefs } from './validate';

const OPTS = { numRuns: 200, seed: 28_003 } as const;
const A = 'm-a';
const B = 'm-b';
const [H0 = '', H1 = ''] = HOUSE_IDS;
const [B0 = '', B1 = ''] = BANK_IDS;

/** A partial bank ref → household copy map (027d: one copy per bank id, one bank id per copy). */
const aliasArb: fc.Arbitrary<Record<string, string>> = fc
  .tuple(fc.shuffledSubarray(BANK_IDS), fc.shuffledSubarray(HOUSE_IDS))
  .map(([b, h]) =>
    Object.fromEntries(
      b.slice(0, Math.min(b.length, h.length)).map((id, i) => [bankRef(id), h[i] ?? '']),
    ),
  );

/** Every recipe id that the person never eats, by brute force over the alias pairs. */
function bruteBlocked(p: FoodPrefs, alias: Readonly<Record<string, string>>): Set<string> {
  const out = new Set<string>();
  for (const [ref, r] of Object.entries(p.taste)) {
    if (r !== 'pass') continue;
    out.add(ref);
    for (const [b, h] of Object.entries(alias)) {
      if (b === ref) out.add(h);
      if (h === ref) out.add(b);
    }
  }
  return out;
}

/** Hard sensitivities as recipe `contains` values, stated independently of `matchedBy`. */
const hardSet = (p: FoodPrefs): Set<Sensitivity> =>
  new Set<Sensitivity>(
    p.sensitivities
      .filter((s) => s.level !== 'smallOk')
      .flatMap((s) => (s.id === 'lactose' ? ['lactose', 'milk'] : [s.id]) as Sensitivity[]),
  );

/** Independent statement of AC4's hard exclusions for one person. */
function hardHits(
  p: FoodPrefs,
  alias: Readonly<Record<string, string>>,
  r: PlannerRecipe,
): boolean {
  const hard = hardSet(p);
  return (
    r.contains.some((c) => hard.has(c)) ||
    r.ingredients.some((i) => i.foodId !== undefined && p.excludedFoodIds.includes(i.foodId)) ||
    bruteBlocked(p, alias).has(r.id)
  );
}

const smallOkSet = (p: FoodPrefs): Set<Sensitivity> =>
  new Set(p.sensitivities.filter((s) => s.level === 'smallOk').flatMap((s) => matchedBy(s.id)));

/** A cell every gate but the eaters' own constraints lets through. */
const cellFor = (r: PlannerRecipe, eaters: readonly string[]): MealCell => ({
  key: `${START}:${r.meals[0] ?? 'lunch'}`,
  date: START,
  meal: r.meals[0] ?? 'lunch',
  kind: eaters.length > 1 ? 'shared' : 'individual',
  eaters,
  cook: eaters[0] ?? null,
  minutes: 600,
  packable: false,
});
/** A lunch-box cell (needs a packable recipe) for one person. */
const lunchboxFor = (who: string): MealCell => ({
  key: `${START}:lunch`,
  date: START,
  meal: 'lunch',
  kind: 'lunchbox',
  eaters: [who],
  cook: who,
  minutes: 600,
  packable: true,
});
/** The same recipe made packable and lunch-eligible, so only the eater's own gates remain. */
const packable = (r: PlannerRecipe): PlannerRecipe => ({
  ...r,
  meals: r.meals.includes('lunch') ? r.meals : ['lunch', ...r.meals],
  tags: r.tags.includes('packable') ? r.tags : [...r.tags, 'packable'],
});
const HOUSEHOLD = { equipment: [...EQUIPMENT] };

const recipesArb = fc
  .integer({ min: 1, max: REFS.length })
  .chain((n) => fc.tuple(...REFS.slice(0, n).map((id) => recipeArb(id))));

describe('blockedOf (AC3)', () => {
  it('blocks every pass ref and its alias, both ways, and nothing else', () => {
    fc.assert(
      fc.property(foodPrefsArb, aliasArb, (p, alias) => {
        const b = blockedOf(p.taste, alias);
        expect(new Set(b)).toEqual(bruteBlocked(p, alias));
        expect([...b]).toEqual([...new Set(b)].sort());
      }),
      OPTS,
    );
  });

  it('a pass on an idea blocks the household copy, and a pass on the copy blocks the idea', () => {
    const alias = { [bankRef(B0)]: H0 };
    expect(blockedOf({ [bankRef(B0)]: 'pass' }, alias)).toEqual([H0, bankRef(B0)].sort());
    expect(blockedOf({ [H0]: 'pass' }, alias)).toEqual([H0, bankRef(B0)].sort());
    expect(blockedOf({ [H1]: 'like', [bankRef(B1)]: 'love' }, alias)).toEqual([]);
  });
});

describe('eaterFromPrefs (AC3, P2)', () => {
  it('defaults deep-equal defaultEater', () => {
    for (const rules of [null, PLAN])
      expect(eaterFromPrefs(A, rules, defaultFoodPrefs(), {})).toEqual(defaultEater(A, rules));
  });

  it('maps the stored fields as they are; every day a rest day', () => {
    fc.assert(
      fc.property(foodPrefsArb, aliasArb, (p, alias) => {
        const e = eaterFromPrefs(A, null, p, alias);
        const own = affinityOf([p.taste], alias);
        expect(e).toEqual({
          memberId: A,
          rules: null,
          dayTypes: Array.from({ length: 7 }, () => 'rest'),
          sensitivities: p.sensitivities,
          avoidTags: p.avoidTags,
          blocked: blockedOf(p.taste, alias),
          excludedFoodIds: p.excludedFoodIds,
          smallOkWeeklyCap: p.smallOkWeeklyCap,
          personalSlots: p.personalSlots,
          ...(Object.keys(own).length > 0 ? { affinity: own } : {}),
        });
      }),
      OPTS,
    );
  });

  it('output always passes validatePlannerInput', () => {
    fc.assert(
      fc.property(
        foodPrefsArb,
        foodPrefsArb,
        aliasArb,
        fc.option(fc.oneof(fc.constant(PLAN), mappedPlanArb), { nil: null }),
        (pa, pb, alias, rules) => {
          const inp: PlannerInput = {
            start: START,
            days: [],
            household: {
              equipment: [],
              rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
            },
            eaters: [eaterFromPrefs(A, rules, pa, alias), eaterFromPrefs(B, null, pb, alias)],
            recipes: [],
            categoryOfFood: {},
            containsOfFood: {},
            seed: 0,
            novelty: { maxNew: 2, strict: true },
            recent: [],
            affinity: {},
            fixed: [],
          };
          const v = validatePlannerInput(inp);
          expect(v.errors.filter((e) => e.path.startsWith('eaters'))).toEqual([]);
        },
      ),
      { ...OPTS, numRuns: 100 },
    );
  });
});

describe('safety invariants (AC4)', () => {
  it('P3: a hard hit is notForEveryone on every cell that person eats, alone or shared', () => {
    fc.assert(
      fc.property(foodPrefsArb, foodPrefsArb, aliasArb, recipesArb, (pa, pb, alias, recipes) => {
        const eaters = [eaterFromPrefs(A, null, pa, alias), eaterFromPrefs(B, null, pb, alias)];
        const prepared = prepareEaters({ start: START, eaters, categoryOfFood: {} });
        for (const r of recipes) {
          const hitA = hardHits(pa, alias, r);
          const hitB = hardHits(pb, alias, r);
          for (const who of [[A], [B], [A, B]]) {
            const res = eligible(r, cellFor(r, who), prepared, HOUSEHOLD);
            const hit = (who.includes(A) && hitA) || (who.includes(B) && hitB);
            if (hit) expect(res).toEqual({ ok: false, reason: 'notForEveryone' });
            else expect(res.ok).toBe(true);
          }
          for (const [who, hit] of [
            [A, hitA],
            [B, hitB],
          ] as const) {
            const res = eligible(packable(r), lunchboxFor(who), prepared, HOUSEHOLD);
            if (hit) expect(res).toEqual({ ok: false, reason: 'notForEveryone' });
            else expect(res.ok).toBe(true);
          }
        }
      }),
      OPTS,
    );
  });

  it('P3: lactose matches milk; a milk allergy does not match a lactose-only mark', () => {
    const r = (contains: Sensitivity[]) => ({ ...cellRecipe, contains });
    const cellRecipe: PlannerRecipe = {
      id: H0,
      known: true,
      meals: ['lunch'],
      totalMinutes: 10,
      activeMinutes: 10,
      equipment: [],
      contains: [],
      tags: [],
      protein: 'none',
      servings: 1,
      ingredients: [],
    };
    const prep = (s: FoodPrefs['sensitivities']) =>
      prepareEaters({
        start: START,
        eaters: [eaterFromPrefs(A, null, asValid({ ...defaultFoodPrefs(), sensitivities: s }), {})],
        categoryOfFood: {},
      });
    const lactose = prep([{ id: 'lactose', level: 'strict' }]);
    expect(eligible(r(['milk']), cellFor(r(['milk']), [A]), lactose, HOUSEHOLD).ok).toBe(false);
    const milk = prep([{ id: 'milk', level: 'allergy' }]);
    expect(eligible(r(['lactose']), cellFor(r(['lactose']), [A]), milk, HOUSEHOLD).ok).toBe(true);
  });

  it('P3: 031 components never use a food hitting any sensitivity (any level) or excluded', () => {
    fc.assert(
      fc.property(foodPrefsArb, mappedPlanArb, (p, rules) => {
        const avoid = new Set(
          componentAvoid(rules, eaterFromPrefs(A, rules, p, {}), CONTAINS_OF_FOOD),
        );
        const hits = new Set(p.sensitivities.flatMap((s) => matchedBy(s.id)));
        for (const g of rules.groups)
          for (const e of g.equivalents) {
            if (e.foodId === undefined) continue;
            const contains = CONTAINS_OF_FOOD[e.foodId];
            const bad =
              p.excludedFoodIds.includes(e.foodId) ||
              contains === undefined ||
              contains.some((c) => hits.has(c));
            if (bad) expect(avoid.has(e.foodId)).toBe(true);
          }
      }),
      { ...OPTS, numRuns: 100 },
    );
  });

  /** `plannerInputArb` with eaters built from prefs, recipe ids that prefs can rate, strict novelty. */
  const generatedArb = fc
    .tuple(plannerInputArb, foodPrefsArb, foodPrefsArb, aliasArb)
    .map(([inp, pa, pb, alias]) => {
      const prefs: Record<string, ValidFoodPrefs> = { [A]: pa, [B]: pb };
      const eaters = inp.eaters.map((e) =>
        eaterFromPrefs(e.memberId, e.rules, prefs[e.memberId] ?? defaultFoodPrefs(), alias),
      );
      const recipes = inp.recipes.map((r, i) => ({ ...r, id: REFS[i] ?? r.id }));
      const input: PlannerInput = {
        ...inp,
        eaters,
        recipes,
        novelty: { maxNew: inp.novelty.maxNew, strict: true },
      };
      return { input, prefs, alias };
    });

  /** A recipe whose `contains` comes from `SMALL_OK_POOL`, quick enough for a personal slot. */
  const denseRecipeArb = (id: string): fc.Arbitrary<PlannerRecipe> =>
    fc
      .record({
        meals: fc.subarray(['lunch', 'dinner'] as const, { minLength: 1 }),
        totalMinutes: fc.integer({ min: 0, max: PERSONAL_LIMITS.maxMinutes }),
        contains: fc.subarray([...SMALL_OK_POOL], { maxLength: 2 }),
        tags: fc.subarray(['packable', 'breakfast', 'snack'] as const),
        protein: fc.constantFrom(...RECIPE_PROTEINS),
        servings: fc.integer({ min: 1, max: 4 }),
        ingredients: ingredientsArb,
      })
      .map((r) => ({
        id,
        known: true,
        equipment: [],
        ...r,
        activeMinutes: r.totalMinutes,
        ingredients: r.ingredients.map((x, i) => ({ key: `i-${String(i)}`, ...x })),
      }));

  /**
   * Inputs where the `smallOk` cap binds (P4 dense): both eaters from `denseCapPrefsArb`, recipes
   * from the same allergen pool, everyone home for every meal, some eaters with a mapped plan (so
   * personal slots are built from plan equivalents too).
   */
  const denseArb = fc
    .record({
      pa: denseCapPrefsArb,
      pb: denseCapPrefsArb,
      ra: fc.oneof(
        { weight: 2, arbitrary: fc.constant(null) },
        { weight: 1, arbitrary: mappedPlanArb },
      ),
      rb: fc.oneof(
        { weight: 2, arbitrary: fc.constant(null) },
        { weight: 1, arbitrary: mappedPlanArb },
      ),
      recipes: fc
        .integer({ min: 2, max: REFS.length })
        .chain((n) => fc.tuple(...REFS.slice(0, n).map(denseRecipeArb))),
      seed: fc.integer({ min: 0, max: 0xffffffff }),
    })
    .map(({ pa, pb, ra, rb, recipes, seed }) => {
      const prefs: Record<string, ValidFoodPrefs> = { [A]: pa, [B]: pb };
      const input: PlannerInput = {
        start: START,
        days: days([A, B]),
        household: {
          equipment: [...EQUIPMENT],
          rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
        },
        eaters: [eaterFromPrefs(A, ra, pa, {}), eaterFromPrefs(B, rb, pb, {})],
        recipes,
        categoryOfFood: CATEGORY_OF_FOOD,
        containsOfFood: CONTAINS_OF_FOOD,
        seed,
        novelty: { maxNew: 7, strict: true },
        recent: [],
        affinity: {},
        fixed: [],
      };
      return { input, prefs, alias: {} };
    });

  const run = (inp: PlannerInput): WeekPlanDraft => {
    const r = generateWeek(inp);
    if (!r.ok) throw new Error(`generate failed: ${JSON.stringify('issues' in r ? r.issues : r)}`);
    return r.value;
  };

  /** A plan item's allergens; a food with no entry (or no id) has them all (fail closed). */
  const itemContains = (inp: PlannerInput, foodId: string | null): readonly Sensitivity[] =>
    foodId !== null && Object.hasOwn(inp.containsOfFood, foodId)
      ? (inp.containsOfFood[foodId] ?? SENSITIVITIES)
      : SENSITIVITIES;

  /**
   * Brute-force P4 for one generated week: `checkAll` passes, nothing eaten hits a hard rule, and
   * each eater's `smallOk` dishes (shared, personal recipes and personal plan items) stay within
   * the cap. Returns each eater's count and cap.
   */
  function checkCap(
    input: PlannerInput,
    prefs: Readonly<Record<string, FoodPrefs>>,
    alias: Readonly<Record<string, string>>,
    d: WeekPlanDraft,
  ): { n: number; cap: number }[] {
    const personal = Object.fromEntries(Object.entries(d.personal).map(([id, x]) => [id, x.meals]));
    expect(isWeekValid(checkAll({ meals: d.meals }, personal, input))).toBe(true);
    const byId = new Map(input.recipes.map((r) => [r.id, r]));
    const recipeOf = (id: string): PlannerRecipe => {
      const r = byId.get(id);
      if (!r) throw new Error('unknown recipe in output');
      return r;
    };
    return input.eaters.map((e) => {
      const p = prefs[e.memberId] ?? defaultFoodPrefs();
      const small = smallOkSet(p);
      const hard = hardSet(p);
      const cap = p.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT;
      const isSmall = (c: readonly Sensitivity[]) => c.some((x) => small.has(x));
      let n = 0;
      for (const m of d.meals) {
        if (!m.eaters.includes(e.memberId) || m.recipeId === null) continue;
        const r = recipeOf(m.recipeId);
        expect(hardHits(p, alias, r)).toBe(false);
        if (isSmall(r.contains)) n += 1;
      }
      for (const m of d.personal[e.memberId]?.meals ?? ([] as PersonalMeal[])) {
        const r = m.recipeId === null ? null : recipeOf(m.recipeId);
        if (r) expect(hardHits(p, alias, r)).toBe(false);
        for (const i of m.items) {
          expect(itemContains(input, i.foodId).some((x) => hard.has(x))).toBe(false);
          if (i.foodId === null) expect(p.excludedFoodIds).toEqual([]);
          else expect(p.excludedFoodIds).not.toContain(i.foodId);
        }
        const viaItems = m.items.some((i) => isSmall(itemContains(input, i.foodId)));
        if ((r !== null && isSmall(r.contains)) || viaItems) n += 1;
      }
      expect(n).toBeLessThanOrEqual(cap);
      return { n, cap };
    });
  }

  it('P4: every generated week passes checkAll; no hard hit; smallOk dishes within the cap', () => {
    fc.assert(
      fc.property(generatedArb, ({ input, prefs, alias }) => {
        checkCap(input, prefs, alias, run(input));
      }),
      OPTS,
    );
  });

  it('P4 dense: the cap holds where it binds, and it binds in at least a quarter of eater-runs', () => {
    let runs = 0;
    let atCap = 0;
    let viaItems = 0;
    fc.assert(
      fc.property(denseArb, ({ input, prefs, alias }) => {
        const d = run(input);
        for (const { n, cap } of checkCap(input, prefs, alias, d)) {
          runs += 1;
          if (cap > 0 && n === cap) atCap += 1;
        }
        for (const x of Object.values(d.personal))
          if (x.meals.some((m) => m.items.length > 0)) viaItems += 1;
      }),
      OPTS,
    );
    expect(atCap / runs).toBeGreaterThanOrEqual(0.25);
    // Item-based personal meals are exercised, so the item branch of the counter is not vacuous.
    expect(viaItems).toBeGreaterThan(0);
  });

  /** A two-eater input over the given recipes, with A's prefs; B on defaults. */
  const handInput = (pa: ValidFoodPrefs, recipes: PlannerRecipe[]): PlannerInput => ({
    start: START,
    days: [],
    household: {
      equipment: [],
      rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
    },
    eaters: [eaterFromPrefs(A, null, pa, {}), eaterFromPrefs(B, null, defaultFoodPrefs(), {})],
    recipes,
    categoryOfFood: {},
    containsOfFood: {},
    seed: 0,
    novelty: { maxNew: 2, strict: true },
    recent: [],
    affinity: {},
    fixed: [],
  });
  const handRecipe = (id: string, contains: Sensitivity[]): PlannerRecipe => ({
    id,
    known: true,
    meals: ['lunch', 'dinner'],
    totalMinutes: 10,
    activeMinutes: 10,
    equipment: [],
    contains,
    tags: ['packable'],
    protein: 'none',
    servings: 2,
    ingredients: [],
  });
  const sharedLunch = (date: string, recipeId: string): CheckedMeal => ({
    key: `${date}:lunch`,
    date,
    meal: 'lunch',
    kind: 'shared',
    eaters: [A, B],
    recipeId,
    leftoverOf: null,
  });

  it('P4: a hand-built week one over the cap yields smallOkCap under that person only', () => {
    const pa = asValid({
      ...defaultFoodPrefs(),
      sensitivities: [{ id: 'lactose', level: 'smallOk' }],
      smallOkWeeklyCap: 1,
    });
    const c = checkAll(
      { meals: [sharedLunch(START, H0), sharedLunch('2027-01-07', H0)] },
      { [A]: [], [B]: [] },
      handInput(pa, [handRecipe(H0, ['milk'])]),
    );
    expect(c.personal[A]).toEqual([{ code: 'smallOkCap', key: '2027-01-07:lunch' }]);
    expect(c.personal[B] ?? []).toEqual([]);
    expect(JSON.stringify(c.shared)).not.toMatch(/lactose|milk|m-a/);
  });

  it('P4: two different smallOk ids share one cap (a gluten dish plus an egg dish at cap 1)', () => {
    const pa = asValid({
      ...defaultFoodPrefs(),
      sensitivities: [
        { id: 'gluten', level: 'smallOk' },
        { id: 'eggs', level: 'smallOk' },
      ],
      smallOkWeeklyCap: 1,
    });
    const inp = handInput(pa, [handRecipe(H0, ['gluten']), handRecipe(H1, ['eggs'])]);
    const c = checkAll(
      { meals: [sharedLunch(START, H0), sharedLunch('2027-01-07', H1)] },
      { [A]: [], [B]: [] },
      inp,
    );
    expect(c.personal[A]).toEqual([{ code: 'smallOkCap', key: '2027-01-07:lunch' }]);
    expect(c.personal[B] ?? []).toEqual([]);
    // Either dish alone is within the cap.
    for (const id of [H0, H1])
      expect(
        checkAll({ meals: [sharedLunch(START, id)] }, { [A]: [], [B]: [] }, inp).personal[A] ?? [],
      ).toEqual([]);
  });

  it('P4: the planner caps smallOk personal slots (prefs-level)', () => {
    const pa = asValid({
      ...defaultFoodPrefs(),
      sensitivities: [{ id: 'gluten', level: 'smallOk' }],
      smallOkWeeklyCap: 1,
      personalSlots: ['breakfast'],
    });
    const toast: PlannerRecipe = {
      ...handRecipe(H0, ['gluten']),
      meals: ['lunch'],
      totalMinutes: 5,
      tags: ['breakfast'],
    };
    const inp: PlannerInput = {
      ...handInput(pa, [toast]),
      // Nobody home for lunch or dinner: only personal slots are planned.
      days: days([A, B], () => ({ lunch: { diners: [] }, dinner: { diners: [] } })),
    };
    const d = run(inp);
    expect(d.meals.filter((m) => m.recipeId !== null)).toEqual([]);
    const uses = (id: string) =>
      (d.personal[id]?.meals ?? []).filter((m) => m.recipeId === H0).length;
    // Without the cap A would get it every morning, as B (no smallOk) does.
    expect(uses(A)).toBe(1);
    expect(uses(B)).toBeGreaterThan(1);
    const personal = Object.fromEntries(Object.entries(d.personal).map(([id, x]) => [id, x.meals]));
    expect(isWeekValid(checkAll({ meals: d.meals }, personal, inp))).toBe(true);
  });

  /** One tightening step that AC4 says can only shrink the eligible set. */
  const tightenArb = (p: FoodPrefs): fc.Arbitrary<FoodPrefs> =>
    fc.oneof(
      // Add a sensitivity or raise a level (smallOk → strict → allergy; lactose stops at strict).
      fc.constantFrom(...SENSITIVITY_LEVELS).chain((level) =>
        fc.constantFrom(...(['gluten', 'milk', 'lactose', 'fish', 'eggs'] as const)).map((id) => {
          const rank = (l: string | undefined) =>
            l === undefined ? -1 : 2 - SENSITIVITY_LEVELS.indexOf(l as never);
          const cur = p.sensitivities.find((s) => s.id === id)?.level;
          const next = id === 'lactose' && level === 'allergy' ? 'strict' : level;
          if (rank(next) <= rank(cur)) return p;
          const rest = p.sensitivities.filter((s) => s.id !== id);
          return {
            ...p,
            sensitivities: [...rest, { id, level: next }].sort(
              (a, b) => SENSITIVITIES.indexOf(a.id) - SENSITIVITIES.indexOf(b.id),
            ),
          };
        }),
      ),
      fc.constantFrom('f-cheese', 'f-fish', 'f-rice', 'f-unknown').map((f) => ({
        ...p,
        excludedFoodIds: [...new Set([...p.excludedFoodIds, f])].sort(),
      })),
      fc
        .constantFrom(...REFS)
        .map((ref) => ({ ...p, taste: { ...p.taste, [ref]: 'pass' as const } })),
    );

  it('P5 monotone: tightening never makes an ineligible (recipe, cell) eligible', () => {
    fc.assert(
      fc.property(
        foodPrefsArb.chain((p) => fc.tuple(fc.constant(p), tightenArb(p).map(asValid))),
        foodPrefsArb,
        aliasArb,
        recipesArb,
        ([before, after], pb, alias, recipes) => {
          const prep = (p: ValidFoodPrefs) =>
            prepareEaters({
              start: START,
              eaters: [eaterFromPrefs(A, null, p, alias), eaterFromPrefs(B, null, pb, alias)],
              categoryOfFood: {},
            });
          const x = prep(before);
          const y = prep(after);
          for (const r of recipes)
            for (const who of [[A], [A, B]])
              if (!eligible(r, cellFor(r, who), x, HOUSEHOLD).ok)
                expect(eligible(r, cellFor(r, who), y, HOUSEHOLD).ok).toBe(false);
        },
      ),
      OPTS,
    );
  });

  it('P5 monotone cap: a week over the cap at c is still over at every lower cap (checkAll)', () => {
    let over = 0;
    fc.assert(
      fc.property(
        denseArb,
        fc.array(fc.option(fc.nat(), { nil: null }), { minLength: 32, maxLength: 32 }),
        ({ input, prefs }, picks) => {
          const pa = prefs[A] ?? defaultFoodPrefs();
          const week = mealCells(input.days).map((c, i): CheckedMeal => {
            const k = picks[i % picks.length] ?? null;
            const r = k === null ? undefined : input.recipes[k % input.recipes.length];
            return {
              key: c.key,
              date: c.date,
              meal: c.meal,
              kind: c.kind,
              eaters: c.eaters,
              recipeId: r?.id ?? null,
              leftoverOf: null,
            };
          });
          const at = (cap: number) => {
            const p = asValid({ ...pa, smallOkWeeklyCap: cap });
            const inp = {
              ...input,
              eaters: input.eaters.map((e) =>
                e.memberId === A ? eaterFromPrefs(A, e.rules, p, {}) : e,
              ),
            };
            const c = checkAll({ meals: week }, { [A]: [], [B]: [] }, inp);
            return {
              capped: (c.personal[A] ?? []).some((v) => v.code === 'smallOkCap'),
              valid: isWeekValid(c),
            };
          };
          const caps = Array.from({ length: 8 }, (_, c) => at(c));
          for (let c = 1; c < caps.length; c += 1) {
            const hi = caps[c];
            const lo = caps[c - 1];
            if (!hi || !lo) throw new Error('cap out of range');
            if (hi.capped) expect(lo.capped).toBe(true);
            if (!hi.valid) expect(lo.valid).toBe(false);
          }
          if (caps.some((x, c) => c > 0 && x.capped)) over += 1;
        },
      ),
      { ...OPTS, numRuns: 100 },
    );
    expect(over).toBeGreaterThan(25);
  });

  it('P6 isolation: B’s prefs never change A’s eater, A’s personal entry or shared codes', () => {
    let compared = 0;
    fc.assert(
      fc.property(generatedArb, foodPrefsArb, ({ input, prefs, alias }, other) => {
        fc.pre(input.eaters.length === 2);
        const a = input.eaters.find((e) => e.memberId === A);
        const b = input.eaters.find((e) => e.memberId === B);
        if (!a || !b) throw new Error('two eaters expected');
        const b2 = eaterFromPrefs(B, b.rules, other, alias);
        expect(eaterFromPrefs(A, a.rules, prefs[A] ?? defaultFoodPrefs(), alias)).toEqual(a);
        const twin = { ...input, eaters: [a, b2] };
        const d1 = run(input);
        const d2 = run(twin);
        // A's eater is identical, so wherever both runs pick the same dish for a cell A eats, A's
        // serving there (scale, gaps, fit) is the same: B's prefs never reach it.
        const servingOf = (d: WeekPlanDraft, key: string) =>
          d.personal[A]?.servings.find((x) => x.key === key);
        for (const m1 of d1.meals) {
          const m2 = d2.meals.find((m) => m.key === m1.key);
          if (!m2 || !m1.eaters.includes(A) || m1.recipeId === null) continue;
          if (m1.recipeId !== m2.recipeId || m1.leftoverOf !== m2.leftoverOf) continue;
          if (JSON.stringify(m1.eaters) !== JSON.stringify(m2.eaters)) continue;
          expect(servingOf(d2, m1.key)).toEqual(servingOf(d1, m1.key));
          if (servingOf(d1, m1.key)) compared += 1;
        }
        // When B's prefs leave every pick unchanged, A's private entry (servings, personal meals)
        // is byte-identical: nothing of B's flows into it.
        if (JSON.stringify(d1.meals) === JSON.stringify(d2.meals))
          expect(JSON.stringify(d2.personal[A])).toBe(JSON.stringify(d1.personal[A]));
        for (const d of [d1, d2]) {
          const c = checkAll(
            { meals: d.meals },
            Object.fromEntries(Object.entries(d.personal).map(([id, x]) => [id, x.meals])),
            twin,
          );
          const shared = JSON.stringify(c.shared);
          expect(shared).not.toMatch(/m-a|m-b|"level"|f-[a-z]/);
        }
      }),
      { ...OPTS, numRuns: 100 },
    );
    expect(compared).toBeGreaterThan(0);
  });
});
