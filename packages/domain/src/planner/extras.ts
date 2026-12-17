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

/** One batch of an extra: cooked at `key`, with `left` servings after the meals served from it. */
export interface ExtraBatch {
  readonly key: string;
  readonly role: ExtraRole;
  readonly recipeId: string;
  readonly servings: number;
  readonly left: number;
}

interface BatchMeal {
  /** A lunch box never holds a batch's servings. */
  readonly kind?: string;
  readonly eaters: readonly PersonId[];
}

interface WithExtras extends BatchMeal {
  readonly key: string;
  readonly extras?: readonly PlannedExtra[];
}

/** Whether two cells have an eater in common (per eater-set batch state, as in `generate`). */
const shareEater = (
  a: { readonly eaters: readonly PersonId[] },
  b: { readonly eaters: readonly PersonId[] },
): boolean => a.eaters.some((id) => b.eaters.includes(id));

/**
 * Servings of a batch a meal holds (032f): one per eater, never a usual portion, which is private
 * to its owner (031b, ADR-094).
 */
export const mealNeed = (eaters: readonly PersonId[]): number => eaters.length;

/** Whether a later meal holds a batch cooked at `cook` (032f): a home meal whose eaters all ate it. */
const holdsBatch = (cook: BatchMeal, d: BatchMeal): boolean =>
  d.kind !== 'lunchbox' && d.eaters.every((id) => cook.eaters.includes(id));

/**
 * A batch's life (032f), the one count `planExtras`, `checkWeek` and `extraBatches` share: a batch
 * cooked at `meals[from]` feeds its cook's eaters, then every meal in `(from, to]` that holds it
 * (`holdsBatch`) takes one serving per eater and counts as a dependent, served or not, so how long
 * a batch lasts depends on attendance alone (ADR-094). `meals` must be chronological.
 */
export function batchLife(
  meals: readonly BatchMeal[],
  from: number,
  to: number,
  servings: number,
): { readonly left: number; readonly deps: number } {
  const cook = meals[from];
  if (!cook) return { left: servings, deps: 0 };
  let left = servings - mealNeed(cook.eaters);
  let deps = 0;
  for (const d of meals.slice(from + 1, to + 1))
    if (holdsBatch(cook, d)) {
      left -= mealNeed(d.eaters);
      deps += 1;
    }
  return { left, deps };
}

/**
 * Servings left per extra batch as `viewer` sees them (032f): a batch is an extra with
 * `leftoverOf: null` on a meal the viewer eats, counted with `batchLife` up to the last meal the
 * viewer eats that is served from it (the cook itself when there is none). So neither a batch
 * cooked on the other member's lone meal nor whether their lone meal took an extra (their private
 * data) changes what the viewer sees (ADR-094); meals the viewer does not eat still count by
 * attendance alone. Batches whose recipe has no known servings are skipped. `meals` must be
 * chronological; the result is in `meals` order.
 */
export function extraBatches(
  meals: readonly WithExtras[],
  servingsOf: (recipeId: string) => number | undefined,
  viewer: PersonId,
): readonly ExtraBatch[] {
  const out: ExtraBatch[] = [];
  meals.forEach((m, i) => {
    if (!m.eaters.includes(viewer)) return;
    for (const x of m.extras ?? []) {
      if (x.leftoverOf !== null) continue;
      const servings = servingsOf(x.recipeId);
      if (servings === undefined) continue;
      let last = i;
      meals.forEach((d, j) => {
        if (
          d.eaters.includes(viewer) &&
          d.extras?.some((y) => y.leftoverOf === m.key && y.role === x.role)
        )
          last = j;
      });
      const { left } = batchLife(meals, i, last, servings);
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
    const batches: { root: MealCell; at: number; recipe: PlannerRecipe }[] = [];
    let live: typeof batches = [];
    home.forEach((c, at) => {
      const need = mealNeed(c.eaters);
      let held = false;
      const still: typeof live = [];
      for (const b of live) {
        if (!shareEater(b.root, c)) {
          still.push(b);
          continue;
        }
        const age = daysBetween(b.root.date, c.date);
        const covered = holdsBatch(b.root, c);
        // Every meal the batch could serve holds its servings, served or not (`batchLife`), so how
        // long it lasts (and what a later meal gets) depends on attendance alone, never on whether
        // one member's hidden meal took it (their leftovers preference, plan fit or caps).
        const life = batchLife(home, b.at, at - 1, b.recipe.servings);
        if (
          leftoverState(age, input.household.rhythm, b.recipe.tags.includes(FREEZES_TAG)) ===
            'expired' ||
          life.deps >= PLANNER_QUOTAS.maxLeftovers ||
          (covered && life.left + FIT_EPSILON < need)
        )
          continue;
        held = true;
        still.push(b);
        if (!covered) continue;
        if (mains.has(c.key) && c.eaters.every((id) => accepts(id)) && servable(b.recipe, c, true))
          add(c, { role, recipeId: b.recipe.id, leftoverOf: b.root.key });
      }
      live = still;
      // No new batch of this role while one lasts for someone at this meal.
      if (held || !mains.has(c.key)) return;
      if (anyFull && !coversAll(c)) return;
      const taste = ctx.taste(c);
      // The notRecent bonus only looks at batches someone at this meal ate.
      const last = batches.filter((b) => shareEater(b.root, c)).at(-1)?.recipe.id;
      // Avoid tags are soft, as for mains (030a): they cost `W.soft`. An extra is optional, so a
      // batch someone at the meal avoids is only cooked when the rest of its score outweighs that
      // (a well-liked dish); every later meal served from it is eaten only by its cook's eaters,
      // whose avoid tags were weighed here.
      const mine = prepared.filter((p) => c.eaters.includes(p.eater.memberId));
      let best: { r: PlannerRecipe; s: number } | undefined;
      for (const r of pool) {
        if (r.servings + FIT_EPSILON < need || !servable(r, c, false)) continue;
        const jitter = nextFloat(
          seedRng(hashString(`${String(input.seed)}:${role}:${c.key}:${r.id}`)),
        )[0];
        const soft = mine.some((p) => r.tags.some((t) => p.eater.avoidTags.includes(t)));
        const s =
          W.affinity * (taste[r.id] ?? 0) +
          (r.id === last ? 0 : W.notRecent) +
          W.jitter * jitter -
          W.soft * (soft ? 1 : 0);
        if (soft && s <= 0) continue;
        if (!best || s > best.s) best = { r, s };
      }
      if (!best) return;
      add(c, { role, recipeId: best.r.id, leftoverOf: null });
      const b = { root: c, at, recipe: best.r };
      batches.push(b);
      live.push(b);
    });
  }
  return out;
}
