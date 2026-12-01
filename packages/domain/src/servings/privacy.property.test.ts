import fc from 'fast-check';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { deepFreeze } from '../../test/arbitraries/plan-rules';
import { CATEGORY_OF_FOOD } from '../../test/arbitraries/planner';
import {
  avoidArb,
  noPlanProfileArb,
  planCaseArb,
  planRulesArb,
  prefArb,
  RUNS,
  serving030,
  type PlanCase,
} from '../../test/arbitraries/servings';
import { DEFAULT_SHARING, projectForViewer, visibleFacets } from '../household/visibility';
import * as needs from '../planner/needs';
import type { PlanRulesContent } from '../plan-rules/types';
import type { PlannedMeal, PlannerRecipe } from '../planner/types';
import { privateServingFacetMap, servingFacetMap } from './facets';
import { servingsErrorFor, servingsForMeal } from './serve';
import type { EaterProfile, MealServing } from './types';

// Test-only wrapper: spies that call through to 030's real functions (S6).
vi.mock('../planner/needs', async (importOriginal) => {
  const m = await importOriginal<typeof import('../planner/needs')>();
  return { ...m, recipePortions: vi.fn(m.recipePortions), slotNeeds: vi.fn(m.slotNeeds) };
});

const OPTS = { numRuns: RUNS, seed: 31_009 } as const;
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const A = 'm-a';
const B = 'm-b';

/** Any profile for `memberId` on this meal and recipe: a plan eater with 030's serving, or none. */
const profileArb = (
  memberId: string,
  meal: PlannedMeal,
  recipe: PlannerRecipe,
): fc.Arbitrary<EaterProfile> =>
  fc.oneof(
    prefArb.map((scale): EaterProfile => ({ kind: 'noPlan', memberId, pref: { scale } })),
    fc
      .record({ rules: planRulesArb, avoid: avoidArb, pref: prefArb })
      .map(({ rules, avoid, pref }): EaterProfile => {
        const serving = serving030(rules, recipe, meal.meal, meal.key);
        return serving
          ? { kind: 'plan', memberId, rules, dayType: 'rest', avoid, serving }
          : { kind: 'noPlan', memberId, pref: { scale: pref } };
      }),
  );

const twoEaterArb = planCaseArb(A).chain((c) => {
  const meal = { ...c.meal, eaters: [A, B] };
  return fc.record({
    meal: fc.constant(meal),
    recipe: fc.constant(c.recipe),
    a1: fc.constant<EaterProfile>(c.profile),
    a2: profileArb(A, meal, c.recipe),
    b: profileArb(B, meal, c.recipe),
  });
});

function serve(meal: PlannedMeal, recipe: PlannerRecipe, profiles: readonly EaterProfile[]) {
  const r = servingsForMeal(meal, recipe, profiles, CATEGORY_OF_FOOD);
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

/** Text keeps its length with a `§` first character; ids and slugs get a `zq` prefix. */
function markInPlace(rules: PlanRulesContent): PlanRulesContent {
  const TEXT = new Set(['name', 'food', 'measure', 'text', 'notes', 'method', 'foodId']);
  const ID = new Set(['id', 'groupId']);
  const go = (v: unknown, key: string): unknown => {
    if (typeof v === 'string')
      return ID.has(key) ? `zq${v}` : TEXT.has(key) && v.length > 0 ? `§${v.slice(1)}` : v;
    if (Array.isArray(v)) return v.map((x) => go(x, key));
    if (v && typeof v === 'object')
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, go(x, k)]));
    return v;
  };
  return go(rules, '') as PlanRulesContent;
}

const byMember = (xs: readonly MealServing[], id: string) =>
  xs.find((x) => x.household.memberId === id);

beforeEach(() => {
  vi.mocked(needs.recipePortions).mockClear();
  vi.mocked(needs.slotNeeds).mockClear();
});

describe('servings privacy', () => {
  it('S6: an eater without a plan gets pref.scale, no components, no diet code path', () => {
    fc.assert(
      fc.property(planCaseArb(A), noPlanProfileArb(B), (c, nb) => {
        const meal = { ...c.meal, eaters: [B] };
        vi.mocked(needs.recipePortions).mockClear();
        vi.mocked(needs.slotNeeds).mockClear();
        const [only] = serve(meal, c.recipe, [nb]);
        expect(only?.private).toBeNull();
        expect(only?.household.components).toEqual([]);
        expect(only?.household.scale).toBe(nb.kind === 'noPlan' ? nb.pref.scale : NaN);
        expect(needs.recipePortions).not.toHaveBeenCalled();
        expect(needs.slotNeeds).not.toHaveBeenCalled();
      }),
      OPTS,
    );
  });

  it("S7: changing A's profile leaves B's household and private parts deep-equal", () => {
    fc.assert(
      fc.property(twoEaterArb, ({ meal, recipe, a1, a2, b }) => {
        const x = serve(meal, recipe, [a1, b]);
        const y = serve(meal, recipe, [b, a2]);
        expect(x.map((s) => s.household.memberId)).toEqual([A, B]);
        expect(byMember(x, B)).toEqual(byMember(y, B));
      }),
      OPTS,
    );
  });

  it('S9: no plan text, bucket or day type reaches the household part', () => {
    fc.assert(
      fc.property(planCaseArb(A), (c) => {
        // Marked in place so the rules stay within `validatePlanRules` bounds (length, slug).
        const marked = markInPlace(c.profile.rules);
        // Food ids are catalog ids (components name them); everything else from the plan is marked.
        const rules = {
          ...marked,
          groups: marked.groups.map((g, i) => ({
            ...g,
            equivalents: g.equivalents.map((e, j) => {
              const foodId = c.profile.rules.groups[i]?.equivalents[j]?.foodId;
              const rest = {
                food: e.food,
                grams: e.grams,
                ...(e.measure ? { measure: e.measure } : {}),
              };
              return foodId === undefined ? rest : { ...rest, foodId };
            }),
          })),
        };
        const [s] = serve(c.meal, c.recipe, [{ ...c.profile, rules }]);
        if (!s) throw new Error('serving');
        const json = JSON.stringify(s.household);
        expect(json).not.toContain('§');
        expect(json).not.toContain('zq');
        for (const k of ['dayType', 'rest', 'training', 'bucket', 'portions', 'compliance', 'why'])
          expect(json).not.toContain(k);
        expect(Object.keys(s.household).sort()).toEqual(
          Object.keys(servingFacetMap(c.meal.kind)).sort(),
        );
        for (const comp of s.household.components)
          expect(Object.keys(comp).sort()).toEqual(['foodId', 'qty', 'unit']);
      }),
      OPTS,
    );
  });

  it('S10: projection follows the portion / meal-name switches and the diet categories', () => {
    fc.assert(
      fc.property(planCaseArb(A), fc.boolean(), (c, shared) => {
        const kind = shared ? 'shared' : 'individual';
        const [s] = serve({ ...c.meal, kind }, c.recipe, [c.profile]);
        if (!s?.private) throw new Error('serving');
        const map = servingFacetMap(kind);
        const portionsOff = visibleFacets(B, A, {
          ...DEFAULT_SHARING,
          portions: false,
          personalMeals: true,
        });
        const namesOff = visibleFacets(B, A, {
          ...DEFAULT_SHARING,
          portions: true,
          personalMeals: false,
        });
        const base = { mealKey: s.household.mealKey, memberId: A };
        expect(projectForViewer(s.household, map, portionsOff)).toEqual(
          shared ? base : s.household,
        );
        expect(projectForViewer(s.household, map, namesOff)).toEqual(shared ? s.household : base);
        expect(projectForViewer(s.household, map, visibleFacets(A, A, DEFAULT_SHARING))).toEqual(
          s.household,
        );

        // Diet data: private by default, visible only per shared category (ADR-033).
        const off = visibleFacets(B, A, DEFAULT_SHARING);
        expect(projectForViewer(s.private, privateServingFacetMap, off)).toEqual({ memberId: A });
        const plan = visibleFacets(B, A, { ...DEFAULT_SHARING, plan: true });
        expect(
          Object.keys(projectForViewer(s.private, privateServingFacetMap, plan)).sort(),
        ).toEqual(['complianceBuckets', 'componentBuckets', 'memberId', 'portions']);
        // Goals without plan: only the plan-fit status, never a bucket, need or served amount.
        const goals = visibleFacets(B, A, { ...DEFAULT_SHARING, goals: true, plan: false });
        const g = projectForViewer(s.private, privateServingFacetMap, goals);
        expect(g).toEqual({ memberId: A, compliance: s.private.compliance });
        for (const k of ['bucket', 'need', 'served', 'portions'])
          expect(JSON.stringify(g)).not.toContain(k);
        const planOnly = visibleFacets(B, A, { ...DEFAULT_SHARING, plan: true, goals: false });
        expect(projectForViewer(s.private, privateServingFacetMap, planOnly)).not.toHaveProperty(
          'compliance',
        );
        const all = visibleFacets(B, A, {
          ...DEFAULT_SHARING,
          plan: true,
          goals: true,
          training: true,
        });
        expect(projectForViewer(s.private, privateServingFacetMap, all)).toEqual(s.private);
        expect(
          projectForViewer(s.private, privateServingFacetMap, visibleFacets(A, A, DEFAULT_SHARING)),
        ).toEqual(s.private);
      }),
      OPTS,
    );
  });

  it('S11: pure: frozen inputs, repeatable, meal unchanged', () => {
    fc.assert(
      fc.property(twoEaterArb, ({ meal, recipe, a1, b }) => {
        const input = deepFreeze(clone({ meal, recipe, profiles: [a1, b] }));
        const x = serve(input.meal, input.recipe, input.profiles);
        const y = serve(input.meal, input.recipe, input.profiles);
        expect(x).toEqual(y);
        expect(input.meal).toEqual(meal);
      }),
      OPTS,
    );
  });
});

describe('servingsErrorFor (invalid profile audience split)', () => {
  it("only the subject sees their profile's issues; the other eater gets a path-less code", () => {
    fc.assert(
      fc.property(planCaseArb(A), prefArb, (c: PlanCase, scale) => {
        const meal = { ...c.meal, eaters: [B, A] };
        const badA: EaterProfile = {
          ...c.profile,
          avoid: Array.from({ length: 5001 }, (_, i) => `f-${String(i)}`),
          serving: { ...c.profile.serving, scale: 1.1 },
        };
        const okB: EaterProfile = { kind: 'noPlan', memberId: B, pref: { scale } };
        const r = servingsForMeal(meal, c.recipe, [okB, badA], CATEGORY_OF_FOOD);
        if (r.ok || r.error !== 'invalidProfile') throw new Error('expected invalidProfile');
        expect(r.memberId).toBe(A);
        const forA = servingsErrorFor(r, A);
        expect(forA.issues.map((i) => i.path)).toEqual(['serving.scale', 'avoid']);
        const forB = servingsErrorFor(r, B);
        expect(forB).toEqual({
          error: 'invalidProfile',
          issues: [{ code: 'othersProfile', path: '' }],
        });
        // Nothing of A's profile (paths, params, member id) reaches B.
        expect(JSON.stringify(forB)).not.toMatch(/serving|avoid|rules|dayType|5000|m-a/);
      }),
      { ...OPTS, numRuns: 50 },
    );
  });

  it('household errors pass through unchanged for every viewer', () => {
    const r = {
      ok: false,
      error: 'invalidRecipe',
      issues: [{ code: 'notFinite', path: 'servings' }],
    } as const;
    expect(servingsErrorFor(r, A)).toEqual(servingsErrorFor(r, B));
    expect(servingsErrorFor({ ok: false, error: 'missingProfile' }, B)).toEqual({
      error: 'missingProfile',
      issues: [],
    });
  });
});

describe('servingsForMeal errors (AC7)', () => {
  it('needs a profile for every eater, the meal recipe and valid profiles', () => {
    fc.assert(
      fc.property(planCaseArb(A), (c: PlanCase) => {
        const meal = { ...c.meal, eaters: [A, B] };
        expect(servingsForMeal(meal, c.recipe, [c.profile], CATEGORY_OF_FOOD)).toEqual({
          ok: false,
          error: 'missingProfile',
        });
        expect(servingsForMeal({ ...meal, recipeId: null }, null, [], CATEGORY_OF_FOOD)).toEqual({
          ok: true,
          value: [],
        });
        expect(servingsForMeal(meal, { ...c.recipe, id: 'other' }, [], CATEGORY_OF_FOOD)).toEqual({
          ok: false,
          error: 'recipeMismatch',
        });
        const wrongKey = { ...c.profile, serving: { ...c.profile.serving, key: 'x' } };
        expect(servingsForMeal(c.meal, c.recipe, [wrongKey], CATEGORY_OF_FOOD)).toMatchObject({
          ok: false,
          error: 'invalidProfile',
          issues: [{ code: 'keyMismatch' }],
        });
      }),
      { ...OPTS, numRuns: 50 },
    );
  });
});
