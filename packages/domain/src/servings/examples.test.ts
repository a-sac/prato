import { describe, expect, it } from 'vitest';
import { CATEGORY_OF_FOOD, PLAN, recipe } from '../../test/arbitraries/planner';
import { plannedMeal, serving030 } from '../../test/arbitraries/servings';
import type { PlanRulesContent } from '../plan-rules/types';
import { DEFAULT_PORTION_PREF, PREF_SCALES } from './bounds';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { planBuckets, slotNeeds } from '../planner/needs';
import { dayCompliance, mealCompliance } from './compliance';
import { fillGaps } from './components';
import { cookQuantities } from './cook';
import { servingsForMeal } from './serve';
import type { EaterProfile } from './types';
import { validateEaterProfile } from './validate';

// Synthetic: dinner asks for 2 cereal portions and 1 protein; bread is listed before rice.
const RULES: PlanRulesContent = {
  groups: [
    {
      id: 'cereais',
      name: 'Cereais',
      equivalents: [
        { food: 'Pão', grams: 50, foodId: 'f-bread' },
        { food: 'Arroz', grams: 100, foodId: 'f-rice' },
      ],
    },
    {
      id: 'proteina',
      name: 'Proteína',
      equivalents: [{ food: 'Frango', grams: 100, foodId: 'f-chicken' }],
    },
  ],
  slots: [
    {
      kind: 'dinner',
      dayTypes: ['rest'],
      exchanges: [
        { groupId: 'cereais', portions: 2 },
        { groupId: 'proteina', portions: 1 },
      ],
    },
  ],
  daily: { rest: {} },
  rules: [],
  tolerance: { pct: 0.1 },
};

// Per serving: 1 cereal portion (100 g rice) and 1 protein portion (100 g chicken).
const RICE_CHICKEN = recipe('r-1', {
  servings: 2,
  ingredients: [
    { key: 'arroz', foodId: 'f-rice', grams: 200 },
    { key: 'frango', foodId: 'f-chicken', grams: 200 },
  ],
});
const MEAL = plannedMeal({ key: '2027-01-04:dinner', meal: 'dinner', recipeId: 'r-1' });

function planProfile(o: Partial<Extract<EaterProfile, { kind: 'plan' }>> = {}): EaterProfile {
  const serving = serving030(o.rules ?? RULES, RICE_CHICKEN, 'dinner', MEAL.key);
  if (!serving) throw new Error('no fit');
  return {
    kind: 'plan',
    memberId: 'm-a',
    rules: RULES,
    dayType: 'rest',
    avoid: [],
    serving,
    ...o,
  };
}
const NO_PLAN: EaterProfile = { kind: 'noPlan', memberId: 'm-b', pref: { scale: 0.75 } };

function serve(profiles: readonly EaterProfile[]) {
  const meal = { ...MEAL, eaters: profiles.map((p) => p.memberId) };
  const r = servingsForMeal(meal, RICE_CHICKEN, profiles, CATEGORY_OF_FOOD);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

describe('shared rice-and-chicken dinner', () => {
  it('fills the carbs gap with more rice for the plan eater; the other eats 0.75', () => {
    const [a, b] = serve([planProfile(), NO_PLAN]);
    expect(a?.household).toEqual({
      mealKey: MEAL.key,
      memberId: 'm-a',
      scale: 1,
      components: [{ foodId: 'f-rice', qty: 100, unit: 'g' }],
    });
    expect(a?.private).toEqual({
      memberId: 'm-a',
      dayType: 'rest',
      portions: [1, 1],
      componentBuckets: [{ bucket: 0, portions: 1 }],
      compliance: 'within',
      complianceBuckets: [
        { bucket: 0, need: 2, served: 2, status: 'within' },
        { bucket: 1, need: 1, served: 1, status: 'within' },
      ],
    });
    expect(b).toEqual({
      household: { mealKey: MEAL.key, memberId: 'm-b', scale: 0.75, components: [] },
      private: null,
    });
    const cook = cookQuantities(
      {
        servings: 2,
        ingredients: [
          { key: 'arroz', foodId: 'f-rice', qty: 200, unit: 'g' },
          { key: 'frango', foodId: 'f-chicken', qty: 200, unit: 'g' },
          { key: 'sal', qty: null, unit: 'g' },
          { key: 'limao', qty: 1, unit: 'unit' },
        ],
      },
      [a?.household, b?.household].flatMap((x) => (x ? [x] : [])),
    );
    expect(cook).toEqual({
      servings: 1.75,
      ingredients: [
        { key: 'arroz', foodId: 'f-rice', unit: 'g', raw: 175, qty: 175 },
        { key: 'frango', foodId: 'f-chicken', unit: 'g', raw: 175, qty: 175 },
        { key: 'sal', unit: 'g', raw: null, qty: null },
        { key: 'limao', unit: 'unit', raw: 0.875, qty: 1 },
      ],
      components: [{ foodId: 'f-rice', unit: 'g', raw: 100, qty: 100 }],
    });
  });

  it('uses the first equivalent in plan order when no recipe food fits, and skips avoided foods', () => {
    const [a] = serve([planProfile({ avoid: ['f-rice'] })]);
    expect(a?.household.components).toEqual([{ foodId: 'f-bread', qty: 50, unit: 'g' }]);
  });

  it('a gap with only avoided equivalents adds nothing and reports below', () => {
    const [a] = serve([planProfile({ avoid: ['f-rice', 'f-bread'] })]);
    expect(a?.household.components).toEqual([]);
    expect(a?.private?.compliance).toBe('outside');
    expect(a?.private?.complianceBuckets).toMatchObject([
      { bucket: 0, status: 'below' },
      { status: 'within' },
    ]);
  });
});

describe('fit cases', () => {
  it('noSlot: a plan without that slot gets no components and no compliance score', () => {
    const lunchOnly = {
      ...RULES,
      slots: RULES.slots.map((s) => ({ ...s, kind: 'lunch' as const })),
    };
    const [a] = serve([planProfile({ rules: lunchOnly })]);
    expect(a?.household.components).toEqual([]);
    expect(a?.private?.compliance).toBe('noSlot');
    expect(a?.private?.complianceBuckets).toEqual([]);
  });

  it('unverified carries over from 030 and adds no components on unreliable portions', () => {
    const p = planProfile();
    if (p.kind !== 'plan') throw new Error('plan');
    const [a] = serve([{ ...p, serving: { ...p.serving, fit: 'unverified' } }]);
    expect(a?.private?.compliance).toBe('unverified');
    expect(a?.household.components).toEqual([]);
    expect(a?.private?.componentBuckets).toEqual([]);
  });

  it('a later 030 serving (039 re-flow) recomputes components; the meal is unchanged', () => {
    const p = planProfile();
    if (p.kind !== 'plan') throw new Error('plan');
    const [a] = serve([{ ...p, serving: { ...p.serving, scale: 0.75 } }]);
    // 0.75 rice + 125 g (1.25 portions) = 2; 0.75 chicken < 0.9 → +25 g chicken.
    expect(a?.household.components).toEqual([
      { foodId: 'f-rice', qty: 125, unit: 'g' },
      { foodId: 'f-chicken', qty: 25, unit: 'g' },
    ]);
    expect(MEAL.recipeId).toBe('r-1');
  });

  it('uses the plan default PLAN lunch with an exact recipe: within, no components', () => {
    const lunch = plannedMeal();
    const serving = serving030(PLAN, recipe('r-1'), 'lunch', lunch.key);
    if (!serving) throw new Error('fit');
    const r = servingsForMeal(
      lunch,
      recipe('r-1'),
      [
        { kind: 'plan', memberId: 'm-a', rules: PLAN, dayType: 'rest', avoid: [], serving },
        { ...NO_PLAN },
      ],
      CATEGORY_OF_FOOD,
    );
    expect(r.ok && r.value[0]?.private?.compliance).toBe('within');
    expect(r.ok && r.value[0]?.household.components).toEqual([]);
  });
});

describe('free meals', () => {
  it('count as freeMeal and are never scored', () => {
    const [a] = serve([planProfile({ avoid: ['f-rice', 'f-bread'] })]);
    const meals = [
      { date: MEAL.date, meal: MEAL.meal, compliance: a?.private?.compliance ?? null },
    ];
    expect(dayCompliance(meals, [])).toEqual({
      within: 0,
      outside: 1,
      freeMeal: 0,
      notApplicable: 0,
    });
    expect(dayCompliance(meals, [{ date: MEAL.date, meal: 'dinner' }])).toEqual({
      within: 0,
      outside: 0,
      freeMeal: 1,
      notApplicable: 0,
    });
  });
});

describe('validateEaterProfile (AC1)', () => {
  it('accepts the preference grid and the default', () => {
    expect(PREF_SCALES).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]);
    expect(DEFAULT_PORTION_PREF).toEqual({ scale: 1 });
    for (const scale of PREF_SCALES)
      expect(validateEaterProfile({ ...NO_PLAN, pref: { scale } }, MEAL).ok).toBe(true);
    expect(validateEaterProfile(planProfile(), MEAL).ok).toBe(true);
  });

  it('reports outOfBounds, badStep, notFinite and keyMismatch with paths only', () => {
    const issues = (p: EaterProfile) => {
      const r = validateEaterProfile(p, MEAL);
      return r.ok ? [] : (r.issues ?? []);
    };
    expect(issues({ ...NO_PLAN, pref: { scale: 2.5 } })).toEqual([
      { code: 'outOfBounds', path: 'pref.scale', params: { min: 0.5, max: 2 } },
    ]);
    expect(issues({ ...NO_PLAN, pref: { scale: 0.4 } })[0]?.code).toBe('outOfBounds');
    expect(issues({ ...NO_PLAN, pref: { scale: 1.1 } })).toEqual([
      { code: 'badStep', path: 'pref.scale' },
    ]);
    expect(issues({ ...NO_PLAN, pref: { scale: Number.NaN } })).toEqual([
      { code: 'notFinite', path: 'pref.scale' },
    ]);
    const p = planProfile();
    if (p.kind !== 'plan') throw new Error('plan');
    const bad: EaterProfile = {
      ...p,
      dayType: 'x' as 'rest',
      avoid: Array.from({ length: 5001 }, (_, i) => `f-${String(i)}`),
      serving: {
        ...p.serving,
        key: 'other',
        scale: 1.1,
        gaps: [
          { bucket: 0, portions: Infinity },
          { bucket: 0.5, portions: 1 },
          { bucket: 0, portions: -1 },
        ],
      },
    };
    expect(issues(bad).map((i) => `${i.code}:${i.path}`)).toEqual([
      'keyMismatch:serving.key',
      'badStep:serving.scale',
      'notFinite:serving.gaps.0',
      'outOfBounds:serving.gaps.1',
      'outOfBounds:serving.gaps.2',
      'outOfBounds:dayType',
      'outOfBounds:avoid',
    ]);
    expect(issues({ ...p, serving: { ...p.serving, scale: 4 } })[0]).toMatchObject({
      code: 'outOfBounds',
      path: 'serving.scale',
    });
  });

  it('refuses out-of-bounds plan rules, and fillGaps stays bounded on them', () => {
    // Synthetic: an equivalent far outside `validatePlanRules` bounds (e.g. a stale stored row).
    const huge = deepFreeze({
      ...RULES,
      groups: RULES.groups.map((g) => ({
        ...g,
        equivalents: g.equivalents.map((e) => ({ ...e, grams: 1e308 })),
      })),
    });
    const p = planProfile();
    if (p.kind !== 'plan') throw new Error('plan');
    const profile = deepFreeze({ ...p, rules: huge });
    expect(validateEaterProfile(profile, MEAL)).toMatchObject({
      ok: false,
      issues: [{ code: 'outOfBounds', path: 'rules' }],
    });
    expect(servingsForMeal(MEAL, RICE_CHICKEN, [profile], CATEGORY_OF_FOOD)).toMatchObject({
      ok: false,
      error: 'invalidProfile',
    });
    for (const rules of [huge, { ...huge, tolerance: { pct: -0.5 } }]) {
      const buckets = planBuckets(rules, CATEGORY_OF_FOOD);
      const needs = slotNeeds(rules, buckets, 'rest', 'dinner');
      if (!needs) throw new Error('needs');
      const filled = fillGaps({
        rules,
        buckets,
        needs,
        portions: [0, 0],
        scale: 1,
        avoid: new Set(),
        recipeFoods: new Set(),
        categoryOfFood: CATEGORY_OF_FOOD,
      });
      // Terminates; any component it keeps reaches the band.
      for (const x of filled) expect(x.grams).toBeGreaterThan(0);
    }
  });

  it('refuses a recipe outside the planner bounds (invalidRecipe)', () => {
    const p = planProfile();
    const bad = (o: Partial<typeof RICE_CHICKEN>) => {
      const r = servingsForMeal(MEAL, { ...RICE_CHICKEN, ...o }, [p], CATEGORY_OF_FOOD);
      return r.ok ? [] : [r.error, ...(r.issues ?? []).map((i) => `${i.code}:${i.path}`)];
    };
    expect(bad({ servings: 0, ingredients: [{ key: 'a', foodId: 'f-rice', grams: 0 }] })).toEqual([
      'invalidRecipe',
      'outOfBounds:servings',
    ]);
    expect(bad({ servings: 1.5 })).toEqual(['invalidRecipe', 'badStep:servings']);
    expect(bad({ servings: Number.NaN })).toEqual(['invalidRecipe', 'notFinite:servings']);
    expect(bad({ ingredients: [{ key: 'a', foodId: 'f-rice', grams: Number.NaN }] })).toEqual([
      'invalidRecipe',
      'notFinite:ingredients.0.grams',
    ]);
    expect(
      bad({
        ingredients: [
          { key: 'a', foodId: 'f-rice', grams: 200 },
          { key: 'b', foodId: 'f-rice', grams: -5000 },
        ],
      }),
    ).toEqual(['invalidRecipe', 'outOfBounds:ingredients.1.grams']);
    expect(
      bad({
        ingredients: Array.from({ length: 61 }, (_, i) => ({ key: `k${String(i)}`, grams: 1 })),
      }),
    ).toEqual(['invalidRecipe', 'outOfBounds:ingredients']);
  });

  it('mealCompliance fails closed: a non-finite served amount is never within', () => {
    const needs = { needs: [{ need: 1, band: { lo: 0.9, hi: 1.1 } }], unmapped: false };
    expect(mealCompliance(needs, [Number.NaN]).status).toBe('unverified');
    expect(mealCompliance(needs, [Infinity]).status).toBe('unverified');
    expect(mealCompliance(needs, [1]).status).toBe('within');
  });

  it('recomputes unverified: a stale or unknown serving.fit cannot add components', () => {
    const p = planProfile();
    if (p.kind !== 'plan') throw new Error('plan');
    // Recipe edited after 030 ran: 400 g of unmapped mass makes its portions unreliable.
    const edited = {
      ...RICE_CHICKEN,
      ingredients: [...RICE_CHICKEN.ingredients, { key: 'molho', grams: 400 }],
    };
    const r = servingsForMeal(
      { ...MEAL, eaters: ['m-a'] },
      edited,
      [{ ...p, serving: { ...p.serving, fit: 'gaps' } }],
      CATEGORY_OF_FOOD,
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.value[0]?.household.components).toEqual([]);
    expect(r.value[0]?.private?.compliance).toBe('unverified');
    const unknown = { ...p, serving: { ...p.serving, fit: 'zzz' as 'gaps' } };
    expect(validateEaterProfile(unknown, MEAL)).toMatchObject({
      ok: false,
      issues: [{ code: 'outOfBounds', path: 'serving.fit' }],
    });
    expect(
      servingsForMeal({ ...MEAL, eaters: ['m-a'] }, edited, [unknown], CATEGORY_OF_FOOD),
    ).toMatchObject({
      ok: false,
      error: 'invalidProfile',
    });
  });

  it('a plan equivalent whose foodId is not a catalog food never reaches the household', () => {
    // Synthetic free text in a plan's foodId, listed first; potato (not a recipe food) is next.
    const SECRET = 'texto livre do plano';
    const rules = {
      ...RULES,
      groups: RULES.groups.map((g) =>
        g.id === 'cereais'
          ? {
              ...g,
              equivalents: [
                { food: 'Texto', grams: 50, foodId: SECRET },
                { food: 'Batata', grams: 150, foodId: 'f-potato' },
              ],
            }
          : g,
      ),
    };
    const [a] = serve([planProfile({ rules, avoid: [] })]);
    expect(JSON.stringify(a?.household)).not.toContain(SECRET);
    expect(a?.household.components).toEqual([{ foodId: 'f-potato', qty: 200, unit: 'g' }]);
    expect(a?.private?.compliance).toBe('within');
    // No usable catalog equivalent left: the gap is reported (below), not filled.
    const [b] = serve([planProfile({ rules, avoid: ['f-potato'] })]);
    expect(JSON.stringify(b?.household)).not.toContain(SECRET);
    expect(b?.household.components).toEqual([]);
    expect(b?.private?.compliance).toBe('outside');
  });

  it('servingsForMeal refuses duplicate eaters (duplicateEater)', () => {
    const p = planProfile();
    expect(
      servingsForMeal({ ...MEAL, eaters: ['m-a', 'm-a'] }, RICE_CHICKEN, [p], CATEGORY_OF_FOOD),
    ).toEqual({ ok: false, error: 'duplicateEater' });
  });

  it('servingsForMeal refuses more than 12 eaters', () => {
    const eaters = Array.from({ length: 13 }, (_, i) => `m-${String(i)}`);
    expect(servingsForMeal({ ...MEAL, eaters }, RICE_CHICKEN, [], CATEGORY_OF_FOOD)).toEqual({
      ok: false,
      error: 'tooManyEaters',
    });
  });
});
