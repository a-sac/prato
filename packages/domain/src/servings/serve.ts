import type { ExchangeCategory } from '../foods/types';
import { planBuckets, recipePortions, slotNeeds } from '../planner/needs';
import type { PlannedMeal, PlannerRecipe } from '../planner/types';
import type { Issue, Result } from '../result';
import { SERVING_BOUNDS } from './bounds';
import { mealCompliance } from './compliance';
import { fillGaps } from './components';
import type { EaterProfile, MealServing, ServingIssueCode } from './types';
import { validateEaterProfile } from './validate';

export type ServingsError =
  'missingProfile' | 'invalidProfile' | 'recipeMismatch' | 'tooManyEaters';

type PlanProfile = Extract<EaterProfile, { kind: 'plan' }>;

function planServing(
  meal: Pick<PlannedMeal, 'key' | 'meal'>,
  recipe: PlannerRecipe,
  p: PlanProfile,
  categoryOfFood: Readonly<Record<string, ExchangeCategory>>,
): MealServing {
  const s = p.serving.scale;
  const buckets = planBuckets(p.rules, categoryOfFood);
  const r = recipePortions(recipe, p.rules, buckets, categoryOfFood);
  const needs = slotNeeds(p.rules, buckets, p.dayType, meal.meal);
  const portions = r.portions.map((x) => s * x);
  // 030 flagged the recipe portions as unreliable: never add components on top of them.
  const unverified = p.serving.fit === 'unverified';
  const filled =
    needs && !unverified
      ? fillGaps({
          rules: p.rules,
          buckets,
          needs,
          portions: r.portions,
          scale: s,
          avoid: new Set(p.avoid),
          recipeFoods: new Set(recipe.ingredients.flatMap((i) => i.foodId ?? [])),
        })
      : [];
  const served = [...portions];
  const slack = portions.map(() => 0);
  for (const c of filled) {
    served[c.bucket] = (served[c.bucket] ?? 0) + c.portions;
    slack[c.bucket] = Math.max(slack[c.bucket] ?? 0, c.slack);
  }
  const compliance = mealCompliance(needs, served, { unverified, slack });
  return {
    household: {
      mealKey: meal.key,
      memberId: p.memberId,
      scale: s,
      components: filled.map((c) => ({ foodId: c.foodId, qty: c.grams, unit: 'g' as const })),
    },
    private: {
      memberId: p.memberId,
      dayType: p.dayType,
      portions,
      componentBuckets: filled.map((c) => ({ bucket: c.bucket, portions: c.portions })),
      compliance: compliance.status,
      complianceBuckets: compliance.buckets,
    },
  };
}

/**
 * One serving per eater of a planned meal, in `meal.eaters` order (AC7). A person without a plan
 * gets their portion preference and no diet data; a person with a plan gets 030's scale plus
 * components for the gaps. Each result depends only on that eater's profile and the recipe; `meal`
 * is never changed. A meal without a recipe has no servings.
 */
export function servingsForMeal(
  meal: Pick<PlannedMeal, 'key' | 'meal' | 'eaters' | 'recipeId'>,
  recipe: PlannerRecipe | null,
  profiles: readonly EaterProfile[],
  categoryOfFood: Readonly<Record<string, ExchangeCategory>>,
): Result<readonly MealServing[], ServingsError, ServingIssueCode> {
  if (meal.recipeId === null) return { ok: true, value: [] };
  if (recipe?.id !== meal.recipeId) return { ok: false, error: 'recipeMismatch' };
  if (meal.eaters.length > SERVING_BOUNDS.maxEaters) return { ok: false, error: 'tooManyEaters' };
  const out: MealServing[] = [];
  for (const memberId of meal.eaters) {
    const p = profiles.find((x) => x.memberId === memberId);
    if (!p) return { ok: false, error: 'missingProfile' };
    const v = validateEaterProfile(p, meal);
    if (!v.ok) {
      const issues: Issue<ServingIssueCode>[] = [...(v.issues ?? [])];
      return { ok: false, error: 'invalidProfile', issues };
    }
    out.push(
      p.kind === 'noPlan'
        ? {
            household: { mealKey: meal.key, memberId, scale: p.pref.scale, components: [] },
            private: null,
          }
        : planServing(meal, recipe, p, categoryOfFood),
    );
  }
  return { ok: true, value: out };
}
