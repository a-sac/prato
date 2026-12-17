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

/** Whether a recipe may be a meal's main dish (032f): a dessert is only ever an extra. */
export const canBeMain = (r: PlannerRecipe): boolean => !r.tags.includes(EXTRA_TAG.dessert);

/**
 * Servings of an extra one person takes at a meal (032f): one for a person with a plan (their main
 * is sized around it), their usual portion otherwise, 1 when unknown. Only for the person's own
 * servings and the cook's totals: a batch's life counts one serving per eater (`mealNeed`), so no
 * member's usual portion shows in which meals are cooked or reheated (ADR-094).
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
  /** A lunch box never holds a batch's servings. */
  readonly kind?: string;
  readonly eaters: readonly PersonId[];
  readonly extras?: readonly PlannedExtra[];
}

/** Whether two cells have an eater in common (per eater-set batch state, as in `generate`). */
const shareEater = (
  a: { readonly eaters: readonly PersonId[] },
  b: { readonly eaters: readonly PersonId[] },
): boolean => a.eaters.some((id) => b.eaters.includes(id));

/**
 * Servings of a batch a meal holds (032f): one per eater, never their usual portion, which is
 * private to its owner (031b, ADR-094).
 */
export const mealNeed = (eaters: readonly PersonId[]): number => eaters.length;

/**
 * Servings left per extra batch (032f), counted as `planExtras` and `checkWeek` do: a batch is an
 * extra with `leftoverOf: null`; it feeds its cook's eaters and then holds one serving per eater for
 * every later home meal (in `meals` order, which must be chronological) whose eaters all ate the
 * cook, up to its last reheated meal, served or not. Batches whose recipe has no known servings
 * are skipped. In `meals` order.
 */
export function extraBatches(
  meals: readonly WithExtras[],
  servingsOf: (recipeId: string) => number | undefined,
): readonly ExtraBatch[] {
  const out: ExtraBatch[] = [];
  meals.forEach((m, i) => {
    for (const x of m.extras ?? []) {
      if (x.leftoverOf !== null) continue;
      const servings = servingsOf(x.recipeId);
      if (servings === undefined) continue;
      let left = servings - mealNeed(m.eaters);
      let last = i;
      meals.forEach((d, j) => {
        if (d.extras?.some((y) => y.leftoverOf === m.key && y.role === x.role)) last = j;
      });
      for (const d of meals.slice(i + 1, last + 1))
        if (d.kind !== 'lunchbox' && d.eaters.every((id) => m.eaters.includes(id)))
          left -= mealNeed(d.eaters);
      out.push({ key: m.key, role: x.role, recipeId: x.recipeId, servings, left });
    }
  });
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
 * servings, its fridge (or freezer) days or `maxLeftovers` run out; no new batch starts on a meal
 * sharing an eater with one that lasts. Every later home meal whose eaters all ate the cook holds
 * its servings and counts as a dependent whether or not it is served, so neither member's private
 * data (on their own hidden meals) moves what the other's meals get (ADR-094). An extra goes to a
 * meal only when every eater may eat it (hard constraints, `max` rules and the `smallOk` cap, see
 * `capsOk`, and for a plan eater some scale of the main with the extras within the band,
 * safety 3); a reheated one needs every eater to accept leftovers and to have eaten its cook.
 */
export function planExtras(ctx: ExtrasContext): ReadonlyMap<string, readonly PlannedExtra[]> {
  const { input, cells, mains, prepared } = ctx;
  const out = new Map<string, PlannedExtra[]>();
  const on = input.extras;
  if (!on || (!on.starter && !on.dessert)) return out;

  const accepts = acceptsOf(input.eaters);
  const recipeById = new Map(ctx.recipes.map((r) => [r.id, r]));
  // Every home meal, filled or not: a batch's life is judged on attendance alone (below).
  const home = cells.filter((c) => c.kind !== 'lunchbox');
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

  /**
   * Hard per-eater caps with the extra added: tag `max` rules and the weekly `smallOk` cap. The
   * tally reads every cell the eater eats only when all of them are also eaten by everyone at `c`
   * (always so on a lone cell); otherwise a capped extra is refused outright, so what one member's
   * hidden meals hold never decides what a shared meal gets (ADR-094, as `covers` for mains).
   */
  const capsOk = (p: PreparedEater, r: PlannerRecipe, c: MealCell): boolean => {
    const id = p.eater.memberId;
    const dishes = (x: MealCell) => {
      const main = mains.get(x.key);
      return [...(main ? [main] : []), ...recipesOf(x.key)];
    };
    const mine = cells.filter((x) => x.eaters.includes(id));
    const visible = mine.every((x) => c.eaters.every((e) => x.eaters.includes(e)));
    for (const rule of p.eater.rules?.rules ?? []) {
      if (rule.kind !== 'count' || rule.subject.type !== 'tag' || rule.max === undefined) continue;
      const tag = rule.subject.id;
      if (!r.tags.includes(tag)) continue;
      if (!visible) return false;
      let n = 1;
      for (const x of mine)
        if (rule.per === 'week' || x.date === c.date)
          n += dishes(x).filter((d) => d.tags.includes(tag)).length;
      if (n > rule.max) return false;
    }
    if (p.smallOk.size > 0 && smallOkHit(p, r)) {
      if (!visible) return false;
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
    // Batch state is per eater-set (028e, ADR-110): a batch only touches cells that share an eater
    // with its cook, so a member's lone cells never move with the other member's private data.
    const batches: { root: MealCell; recipe: PlannerRecipe; left: number; deps: number }[] = [];
    let live: typeof batches = [];
    for (const c of home) {
      const need = mealNeed(c.eaters);
      let held = false;
      const still: typeof live = [];
      for (const b of live) {
        if (!shareEater(b.root, c)) {
          still.push(b);
          continue;
        }
        const age = daysBetween(b.root.date, c.date);
        const covered = c.eaters.every((id) => b.root.eaters.includes(id));
        if (
          leftoverState(age, input.household.rhythm, b.recipe.tags.includes(FREEZES_TAG)) ===
            'expired' ||
          b.deps >= PLANNER_QUOTAS.maxLeftovers ||
          (covered && b.left + FIT_EPSILON < need)
        )
          continue;
        held = true;
        still.push(b);
        if (!covered) continue;
        if (mains.has(c.key) && c.eaters.every((id) => accepts(id)) && servable(b.recipe, c, true))
          add(c, { role, recipeId: b.recipe.id, leftoverOf: b.root.key });
        // Every meal the batch could serve holds its servings, served or not, so how long it lasts
        // (and what a later meal gets) depends on attendance alone, never on whether one member's
        // hidden meal took it (their leftovers preference, plan fit or caps).
        b.left -= need;
        b.deps += 1;
      }
      live = still;
      // No new batch of this role while one lasts for someone at this meal.
      if (held || !mains.has(c.key)) continue;
      if (anyFull && !coversAll(c)) continue;
      const taste = ctx.taste(c);
      // The notRecent bonus only looks at batches someone at this meal ate.
      const last = batches.filter((b) => shareEater(b.root, c)).at(-1)?.recipe.id;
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
      const b = { root: c, recipe: best.r, left: best.r.servings - need, deps: 0 };
      batches.push(b);
      live.push(b);
    }
  }
  return out;
}
