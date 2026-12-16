import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  CONTAINS_OF_FOOD,
  mappedPlanArb,
  PLAN,
  plannerInputArb,
  recipeArb,
  START,
} from '../../test/arbitraries/planner';
import { BANK_IDS, foodPrefsArb, HOUSE_IDS, REFS } from '../../test/arbitraries/prefs';
import { EQUIPMENT } from '../context/types';
import { SMALL_OK_WEEKLY_CAP_DEFAULT } from '../planner/bounds';
import { isWeekValid } from '../planner/check';
import { eligible, matchedBy, prepareEaters } from '../planner/eligible';
import { generateWeek } from '../planner/generate';
import { checkAll } from '../planner/personal';
import type { MealCell, PlannerInput, PlannerRecipe, WeekPlanDraft } from '../planner/types';
import { validatePlannerInput } from '../planner/validate';
import { bankRef } from '../recipes/pool';
import { SENSITIVITIES, SENSITIVITY_LEVELS, type Sensitivity } from '../sensitivities';
import { componentAvoid } from '../servings/components';
import { defaultEater } from '../week/input';
import { blockedOf, eaterFromPrefs } from './eater';
import type { FoodPrefs } from './types';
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

/** Independent statement of AC4's hard exclusions for one person. */
function hardHits(
  p: FoodPrefs,
  alias: Readonly<Record<string, string>>,
  r: PlannerRecipe,
): boolean {
  const hard = new Set<Sensitivity>(
    p.sensitivities
      .filter((s) => s.level !== 'smallOk')
      .flatMap((s) => (s.id === 'lactose' ? ['lactose', 'milk'] : [s.id]) as Sensitivity[]),
  );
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
        eaters: [eaterFromPrefs(A, null, { ...defaultFoodPrefs(), sensitivities: s }, {})],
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
      const prefs: Record<string, FoodPrefs> = { [A]: pa, [B]: pb };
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

  const run = (inp: PlannerInput): WeekPlanDraft => {
    const r = generateWeek(inp);
    if (!r.ok) throw new Error(`generate failed: ${JSON.stringify('issues' in r ? r.issues : r)}`);
    return r.value;
  };

  it('P4: every generated week passes checkAll; no hard hit; smallOk dishes within the cap', () => {
    fc.assert(
      fc.property(generatedArb, ({ input, prefs, alias }) => {
        const d = run(input);
        const personal = Object.fromEntries(
          Object.entries(d.personal).map(([id, x]) => [id, x.meals]),
        );
        expect(isWeekValid(checkAll({ meals: d.meals }, personal, input))).toBe(true);
        const byId = new Map(input.recipes.map((r) => [r.id, r]));
        for (const e of input.eaters) {
          const p = prefs[e.memberId] ?? defaultFoodPrefs();
          const small = smallOkSet(p);
          const cap = p.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT;
          const eaten = [
            ...d.meals.filter((m) => m.eaters.includes(e.memberId)).map((m) => m.recipeId),
            ...(d.personal[e.memberId]?.meals ?? []).map((m) => m.recipeId),
          ].flatMap((id) => (id === null ? [] : [byId.get(id)]));
          let n = 0;
          for (const r of eaten) {
            if (!r) throw new Error('unknown recipe in output');
            expect(hardHits(p, alias, r)).toBe(false);
            if (r.contains.some((c) => small.has(c))) n += 1;
          }
          expect(n).toBeLessThanOrEqual(cap);
        }
      }),
      OPTS,
    );
  });

  it('P4: a hand-built week one over the cap yields smallOkCap under that person only', () => {
    const pa: FoodPrefs = {
      ...defaultFoodPrefs(),
      sensitivities: [{ id: 'lactose', level: 'smallOk' }],
      smallOkWeeklyCap: 1,
    };
    const milky: PlannerRecipe = {
      id: H0,
      known: true,
      meals: ['lunch', 'dinner'],
      totalMinutes: 10,
      activeMinutes: 10,
      equipment: [],
      contains: ['milk'],
      tags: ['packable'],
      protein: 'none',
      servings: 2,
      ingredients: [],
    };
    const inp: PlannerInput = {
      start: START,
      days: [],
      household: {
        equipment: [],
        rhythm: { kind: 'everyMeal', batchDays: [0], fridgeDays: 2, useFreezer: false },
      },
      eaters: [eaterFromPrefs(A, null, pa, {}), eaterFromPrefs(B, null, defaultFoodPrefs(), {})],
      recipes: [milky],
      categoryOfFood: {},
      containsOfFood: {},
      seed: 0,
      novelty: { maxNew: 2, strict: true },
      recent: [],
      affinity: {},
      fixed: [],
    };
    const meal = (date: string, m: 'lunch' | 'dinner') => ({
      key: `${date}:${m}`,
      date,
      meal: m,
      kind: 'shared' as const,
      eaters: [A, B],
      recipeId: H0,
      leftoverOf: null,
    });
    const c = checkAll(
      { meals: [meal(START, 'lunch'), meal('2027-01-07', 'lunch')] },
      { [A]: [], [B]: [] },
      inp,
    );
    expect(c.personal[A]).toEqual([{ code: 'smallOkCap', key: '2027-01-07:lunch' }]);
    expect(c.personal[B] ?? []).toEqual([]);
    expect(JSON.stringify(c.shared)).not.toMatch(/lactose|milk|m-a/);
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
      fc.integer({ min: 0, max: 7 }).map((cap) => ({
        ...p,
        smallOkWeeklyCap: Math.min(cap, p.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT),
      })),
    );

  it('P5 monotone: tightening never makes an ineligible (recipe, cell) eligible', () => {
    fc.assert(
      fc.property(
        foodPrefsArb.chain((p) => fc.tuple(fc.constant(p), tightenArb(p))),
        foodPrefsArb,
        aliasArb,
        recipesArb,
        ([before, after], pb, alias, recipes) => {
          const prep = (p: FoodPrefs) =>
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

  it('P6 isolation: B’s prefs never change A’s eater, A’s personal entry or shared codes', () => {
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
        // A's single-eater cells may differ only through shared picks; A's eater is identical.
        const own = (d: WeekPlanDraft) =>
          d.meals.filter((m) => m.eaters.length === 1 && m.eaters[0] === A).map((m) => m.key);
        expect(own(d1)).toEqual(own(d2));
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
  });
});
