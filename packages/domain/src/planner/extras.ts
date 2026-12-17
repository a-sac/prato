import type { PersonId } from '../context/types';
import { daysBetween } from '../dates';
import { hashString, nextFloat, seedRng } from '../random';
import { FREEZES_TAG, type PlannerRecipe, type RecipeTag } from '../recipes/types';
import {
  FIT_EPSILON,
  PLANNER_QUOTAS,
  PLANNER_WEIGHTS as W,
  SMALL_OK_WEEKLY_CAP_DEFAULT,
} from './bounds';
import { eligible, fitWithExtrasFor, smallOkHit, type PreparedEater } from './eligible';
import { acceptsOf, leftoverState } from './leftovers';
import {
  EXTRA_ROLES,
  type Eater,
  type ExtraRole,
  type MealCell,
  type PlannedExtra,
  type PlannerInput,
} from './types';

/** The tag a recipe needs to serve as each extra (032f): the role is derived from it. */
export const EXTRA_TAG: Readonly<Record<ExtraRole, RecipeTag>> = {
  starter: 'soup',
  dessert: 'dessert',
};

/**
 * Servings of an extra one person takes at a meal (032f): one for a person with a plan (their main
 * is sized around it), their usual portion otherwise, 1 when unknown.
 */
export function eaterPortion(e: Eater | undefined): number {
  if (!e || e.rules) return 1;
  return e.usualPortion ?? 1;
}

/** One batch of an extra: cooked at `key`, with `left` servings after every meal served from it. */
export interface ExtraBatch {
  readonly key: string;
  readonly role: ExtraRole;
  readonly recipeId: string;
  readonly servings: number;
  readonly left: number;
}

interface WithExtras {
  readonly key: string;
  readonly eaters: readonly PersonId[];
  readonly extras?: readonly PlannedExtra[];
}

/** Σ eater portions of a meal (`portionOf` per member). */
export const mealNeed = (
  eaters: readonly PersonId[],
  portionOf: (memberId: PersonId) => number,
): number => eaters.reduce((s, id) => s + portionOf(id), 0);

/**
 * Servings left per extra batch (032f): a batch is an extra with `leftoverOf: null`, and every
 * extra of the same role and recipe pointing at its meal eats from it, Σ eater portions per meal.
 * Batches whose recipe has no known servings are skipped. In `meals` order.
 */
export function extraBatches(
  meals: readonly WithExtras[],
  servingsOf: (recipeId: string) => number | undefined,
  portionOf: (memberId: PersonId) => number,
): readonly ExtraBatch[] {
  const out: ExtraBatch[] = [];
  for (const m of meals)
    for (const x of m.extras ?? []) {
      if (x.leftoverOf !== null) continue;
      const servings = servingsOf(x.recipeId);
      if (servings === undefined) continue;
      let left = servings - mealNeed(m.eaters, portionOf);
      for (const d of meals)
        for (const y of d.extras ?? [])
          if (y.leftoverOf === m.key && y.role === x.role && y.recipeId === x.recipeId)
            left -= mealNeed(d.eaters, portionOf);
      out.push({ key: m.key, role: x.role, recipeId: x.recipeId, servings, left });
    }
  return out;
}

export interface ExtrasContext {
  readonly input: PlannerInput;
  /** `mealCells` order (chronological). */
  readonly cells: readonly MealCell[];
  /** The main recipe of every filled cell (fixed or picked). */
  readonly mains: ReadonlyMap<string, PlannerRecipe>;
  readonly prepared: readonly PreparedEater[];
  /** Sorted by id. */
  readonly recipes: readonly PlannerRecipe[];
  /** The taste that ranks a pick for this cell (028e: never another member's on a lone cell). */
  readonly taste: (cell: MealCell) => Readonly<Record<string, number>>;
}

/**
 * Soup starters and homemade desserts for home meals (032f AC11), after the mains. Per role switched
 * on, in chronological order: a batch is cooked (`leftoverOf: null`) on a meal with time for it,
 * preferably one everyone at home that week eats, and later meals are served from it until its
 * servings, its fridge (or freezer) days or `maxLeftovers` run out; no new batch starts while one
 * lasts. An extra goes to a meal only when every eater may eat it (hard constraints, `max` rules,
 * the `smallOk` cap, and for a plan eater some scale of the main with the extras within the band,
 * safety 3); a reheated one needs every eater to accept leftovers and to have eaten its cook.
 */
export function planExtras(ctx: ExtrasContext): ReadonlyMap<string, readonly PlannedExtra[]> {
  const { input, cells, mains, prepared } = ctx;
  const out = new Map<string, PlannedExtra[]>();
  const on = input.extras;
  if (!on || (!on.starter && !on.dessert)) return out;

  const byId = new Map(input.eaters.map((e) => [e.memberId, e]));
  const portionOf = (id: PersonId) => eaterPortion(byId.get(id));
  const accepts = acceptsOf(input.eaters);
  const recipeById = new Map(ctx.recipes.map((r) => [r.id, r]));
  const home = cells.filter((c) => c.kind !== 'lunchbox' && mains.has(c.key));
  const homeEaters = new Set(home.flatMap((c) => c.eaters));
  const coversAll = (c: MealCell) => [...homeEaters].every((id) => c.eaters.includes(id));
  // A batch starts where everyone at home that week eats, when such a meal exists, so one member's
  // lone meal never holds the pot from the other (`eaters ⊆` its cook).
  const anyFull = home.some(coversAll);
  const extrasOf = (key: string) => out.get(key) ?? [];
  const recipesOf = (key: string) =>
    extrasOf(key).flatMap((x) => {
      const r = recipeById.get(x.recipeId);
      return r ? [r] : [];
    });

  /** Hard per-eater caps with the extra added: tag `max` rules and the weekly `smallOk` cap. */
  const capsOk = (p: PreparedEater, r: PlannerRecipe, c: MealCell): boolean => {
    const id = p.eater.memberId;
    const dishes = (x: MealCell) => {
      const main = mains.get(x.key);
      return [...(main ? [main] : []), ...recipesOf(x.key)];
    };
    const mine = cells.filter((x) => x.eaters.includes(id));
    for (const rule of p.eater.rules?.rules ?? []) {
      if (rule.kind !== 'count' || rule.subject.type !== 'tag' || rule.max === undefined) continue;
      const tag = rule.subject.id;
      if (!r.tags.includes(tag)) continue;
      let n = 1;
      for (const x of mine)
        if (rule.per === 'week' || x.date === c.date)
          n += dishes(x).filter((d) => d.tags.includes(tag)).length;
      if (n > rule.max) return false;
    }
    if (p.smallOk.size > 0 && smallOkHit(p, r)) {
      const cap = p.eater.smallOkWeeklyCap ?? SMALL_OK_WEEKLY_CAP_DEFAULT;
      let n = 1;
      for (const x of mine) n += dishes(x).filter((d) => smallOkHit(p, d)).length;
      if (n > cap) return false;
    }
    return true;
  };

  const servable = (r: PlannerRecipe, c: MealCell, reheat: boolean): boolean => {
    const main = mains.get(c.key);
    if (!main || main.id === r.id) return false;
    if (!eligible(r, c, prepared, input.household, { reheat }).ok) return false;
    const with_ = [...recipesOf(c.key), r];
    for (const p of prepared) {
      if (!c.eaters.includes(p.eater.memberId)) continue;
      const fit = fitWithExtrasFor(p, main, with_, c.date, c.meal);
      if (fit && !fit.ok) return false;
      if (!capsOk(p, r, c)) return false;
    }
    return true;
  };

  const add = (c: MealCell, x: PlannedExtra) => {
    // `EXTRA_ROLES` order: starters are planned first.
    out.set(c.key, [...extrasOf(c.key), x]);
  };

  for (const role of EXTRA_ROLES) {
    if (!on[role]) continue;
    const pool = ctx.recipes.filter((r) => r.known && r.tags.includes(EXTRA_TAG[role]));
    if (pool.length === 0) continue;
    let batch: { root: MealCell; recipe: PlannerRecipe; left: number; deps: number } | undefined;
    let last: string | undefined;
    for (const c of home) {
      const need = mealNeed(c.eaters, portionOf);
      if (batch) {
        const age = daysBetween(batch.root.date, c.date);
        const freezes = batch.recipe.tags.includes(FREEZES_TAG);
        if (
          leftoverState(age, input.household.rhythm, freezes) === 'expired' ||
          batch.deps >= PLANNER_QUOTAS.maxLeftovers ||
          batch.left + FIT_EPSILON < need
        )
          batch = undefined;
      }
      if (batch) {
        const b = batch;
        if (
          c.eaters.every((id) => accepts(id) && b.root.eaters.includes(id)) &&
          servable(b.recipe, c, true)
        ) {
          add(c, { role, recipeId: b.recipe.id, leftoverOf: b.root.key });
          b.left -= need;
          b.deps += 1;
        }
        // No new batch of this role while one lasts.
        continue;
      }
      if (anyFull && !coversAll(c)) continue;
      const taste = ctx.taste(c);
      let best: { r: PlannerRecipe; s: number } | undefined;
      for (const r of pool) {
        if (r.servings + FIT_EPSILON < need || !servable(r, c, false)) continue;
        const jitter = nextFloat(
          seedRng(hashString(`${String(input.seed)}:${role}:${c.key}:${r.id}`)),
        )[0];
        const s =
          W.affinity * (taste[r.id] ?? 0) + (r.id === last ? 0 : W.notRecent) + W.jitter * jitter;
        if (!best || s > best.s) best = { r, s };
      }
      if (!best) continue;
      add(c, { role, recipeId: best.r.id, leftoverOf: null });
      batch = { root: c, recipe: best.r, left: best.r.servings - need, deps: 0 };
      last = best.r.id;
    }
  }
  return out;
}
