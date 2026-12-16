import type { PersonId } from '../context/types';
import type { ExchangeCategory } from '../foods/types';
import type { PlanRulesContent } from '../plan-rules/types';
import type { Eater, PlannerRecipe } from '../planner/types';
import type { Sensitivity } from '../sensitivities';
import { componentAvoid } from '../servings/components';
import { servingsForMeal } from '../servings/serve';
import type { PersonWeekDoc, WeekDoc } from './types';

/** Own-only plan-fit badge codes on Semana (spec 033d): 031's compliance minus `noSlot`. */
export const PLAN_FITS = ['within', 'outside', 'unverified'] as const;
export type PlanFit = (typeof PLAN_FITS)[number];

/**
 * The viewer's own plan fit per meal key (spec 033d badges), computed on read and never stored:
 * for each cell the viewer eats with a stored private `Serving`, 031's `mealCompliance` of their
 * serving (components included); for each own personal meal, its stored fit (`gaps` reads as
 * `outside`: below the slot's band). Empty without a plan. `person` is the viewer's own stored
 * sensitivities and excluded foods (028b): a plan equivalent they avoid is not served, so a meal
 * that falls below the plan without it reads `outside`. Only the viewer's own data goes in; the
 * result must only ever be sent to the viewer.
 */
export function planFitsOf(
  viewer: PersonId,
  doc: Pick<WeekDoc, 'meals'>,
  own: Pick<PersonWeekDoc, 'meals' | 'servings'> | null,
  rules: PlanRulesContent | null,
  recipes: readonly PlannerRecipe[],
  categoryOfFood: Readonly<Record<string, ExchangeCategory>>,
  containsOfFood: Readonly<Record<string, readonly Sensitivity[]>>,
  person: Pick<Eater, 'sensitivities' | 'excludedFoodIds'>,
): Record<string, PlanFit> {
  const out: Record<string, PlanFit> = {};
  if (!rules || !own) return out;
  const byId = new Map(recipes.map((r) => [r.id, r]));
  const avoid = componentAvoid(rules, person, containsOfFood);
  for (const serving of own.servings) {
    const m = doc.meals.find((x) => x.key === serving.key);
    if (!m?.recipeId || !m.eaters.includes(viewer)) continue;
    const r = servingsForMeal(
      { key: m.key, meal: m.meal, eaters: [viewer], recipeId: m.recipeId },
      byId.get(m.recipeId) ?? null,
      [{ kind: 'plan', memberId: viewer, rules, dayType: 'rest', avoid, serving }],
      categoryOfFood,
    );
    const status = r.ok ? r.value[0]?.private?.compliance : undefined;
    if (status === 'within' || status === 'outside' || status === 'unverified') out[m.key] = status;
  }
  for (const m of own.meals)
    if (m.recipeId !== null || m.items.length > 0)
      if (m.fit !== null) out[m.key] = m.fit === 'gaps' ? 'outside' : m.fit;
  return out;
}
