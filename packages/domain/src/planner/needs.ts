import { EXCHANGE_CATEGORIES, type ExchangeCategory } from '../foods/types';
import { effectiveTolerance, exchangeBand, slotsFor, type Band } from '../plan-rules/tolerance';
import type { DayType, PlanRulesContent, SlotKind } from '../plan-rules/types';
import type { PlannerRecipe } from '../recipes/types';

/** Plan exchange groups merged by shared 021 category; the unit recipes are measured in. */
export interface Bucket {
  /** Group ids in plan order. */
  readonly groups: readonly string[];
  /** 021 categories in canonical order (never `other`). */
  readonly categories: readonly ExchangeCategory[];
}

export interface BucketNeed {
  readonly need: number;
  readonly band: Band;
}

export interface SlotNeeds {
  /** One per bucket, in bucket order; `need = 0` and band `[0, 0]` for buckets the slot does not list. */
  readonly needs: readonly BucketNeed[];
  /** A slot group has no mapped equivalent, so it is in no bucket and cannot be checked. */
  readonly unmapped: boolean;
}

/** Per-serving amounts of a recipe. */
export interface RecipePortions {
  /** Portions per bucket, in bucket order. */
  readonly portions: readonly number[];
  readonly bucketedGrams: number;
  readonly otherGrams: number;
  /** Grams the planner cannot place in a bucket (no `foodId`, unknown food, category with no bucket). */
  readonly unverifiedGrams: number;
}

type CategoryOf = Readonly<Record<string, ExchangeCategory>>;

/** Own-property lookup: a food id such as `constructor` never reaches the prototype. */
export function categoryOf(map: CategoryOf, foodId: string): ExchangeCategory | undefined {
  return Object.prototype.hasOwnProperty.call(map, foodId) ? map[foodId] : undefined;
}

/**
 * Groups the plan's exchange groups into buckets. A group's categories are the 021 categories of its
 * mapped equivalents (`other` ignored); groups sharing a category merge. Groups with no category
 * are in no bucket (unmapped). Buckets are ordered by their first group in plan order.
 */
export function planBuckets(
  rules: PlanRulesContent,
  categoryOfFood: CategoryOf,
): readonly Bucket[] {
  const n = rules.groups.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let r = i;
    while (parent[r] !== r) r = parent[r] ?? r;
    return r;
  };
  const cats: Set<ExchangeCategory>[] = rules.groups.map((g) => {
    const s = new Set<ExchangeCategory>();
    for (const e of g.equivalents) {
      const c = e.foodId === undefined ? undefined : categoryOf(categoryOfFood, e.foodId);
      if (c !== undefined && c !== 'other') s.add(c);
    }
    return s;
  });
  const firstWith = new Map<ExchangeCategory, number>();
  cats.forEach((s, i) => {
    for (const c of s) {
      const j = firstWith.get(c);
      if (j === undefined) firstWith.set(c, i);
      else {
        // Union by smallest index keeps the root at the bucket's first group.
        const a = find(i);
        const b = find(j);
        if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
      }
    }
  });
  const byRoot = new Map<number, { groups: string[]; cats: Set<ExchangeCategory> }>();
  rules.groups.forEach((g, i) => {
    const s = cats[i];
    if (!s || s.size === 0) return;
    const r = find(i);
    const b = byRoot.get(r) ?? { groups: [], cats: new Set<ExchangeCategory>() };
    b.groups.push(g.id);
    for (const c of s) b.cats.add(c);
    byRoot.set(r, b);
  });
  return [...byRoot.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, b]) => ({
      groups: b.groups,
      categories: EXCHANGE_CATEGORIES.filter((c) => b.cats.has(c)),
    }));
}

function bucketOfGroup(buckets: readonly Bucket[]): ReadonlyMap<string, number> {
  const m = new Map<string, number>();
  buckets.forEach((b, i) => {
    for (const g of b.groups) m.set(g, i);
  });
  return m;
}

/**
 * Exchange portions a slot asks for, per bucket, with 020's tolerance band. `null` when the plan has
 * no slot of that kind on that day type (`noSlot`).
 */
export function slotNeeds(
  rules: PlanRulesContent,
  buckets: readonly Bucket[],
  dayType: DayType,
  slot: SlotKind,
): SlotNeeds | null {
  const s = slotsFor(rules, dayType).find((x) => x.kind === slot);
  if (!s) return null;
  const of = bucketOfGroup(buckets);
  const need = buckets.map(() => 0);
  let unmapped = false;
  for (const ex of s.exchanges) {
    const b = of.get(ex.groupId);
    if (b === undefined) unmapped = true;
    else need[b] = (need[b] ?? 0) + ex.portions;
  }
  const pct = effectiveTolerance(rules);
  return {
    needs: need.map((n) => ({ need: n, band: n > 0 ? exchangeBand(n, pct) : { lo: 0, hi: 0 } })),
    unmapped,
  };
}

function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  const hi = s[mid] ?? 0;
  return s.length % 2 === 1 ? hi : ((s[mid - 1] ?? hi) + hi) / 2;
}

/** Precomputed lookups for `recipePortions`; build once per (plan, catalog). */
export interface PortionIndex {
  readonly buckets: number;
  readonly equivalent: ReadonlyMap<string, { readonly bucket: number; readonly grams: number }>;
  readonly category: ReadonlyMap<
    ExchangeCategory,
    { readonly bucket: number; readonly grams: number }
  >;
  readonly categoryOfFood: CategoryOf;
}

export function portionIndex(
  rules: PlanRulesContent,
  buckets: readonly Bucket[],
  categoryOfFood: CategoryOf,
): PortionIndex {
  const of = bucketOfGroup(buckets);
  const equivalent = new Map<string, { bucket: number; grams: number }>();
  const grams: number[][] = buckets.map(() => []);
  for (const g of rules.groups) {
    const b = of.get(g.id);
    if (b === undefined) continue;
    for (const e of g.equivalents) {
      if (e.foodId === undefined) continue;
      if (!equivalent.has(e.foodId)) equivalent.set(e.foodId, { bucket: b, grams: e.grams });
      const c = categoryOf(categoryOfFood, e.foodId);
      if (c !== undefined && c !== 'other') grams[b]?.push(e.grams);
    }
  }
  const category = new Map<ExchangeCategory, { bucket: number; grams: number }>();
  buckets.forEach((bk, i) => {
    const m = median(grams[i] ?? []);
    for (const c of bk.categories) category.set(c, { bucket: i, grams: m });
  });
  return { buckets: buckets.length, equivalent, category, categoryOfFood };
}

export function portionsWith(index: PortionIndex, recipe: PlannerRecipe): RecipePortions {
  const portions = Array.from({ length: index.buckets }, () => 0);
  let bucketedGrams = 0;
  let otherGrams = 0;
  let unverifiedGrams = 0;
  const per = 1 / recipe.servings;
  for (const ing of recipe.ingredients) {
    if (ing.grams === undefined) continue;
    const g = ing.grams * per;
    const id = ing.foodId;
    const cat = id === undefined ? undefined : categoryOf(index.categoryOfFood, id);
    if (cat === 'other') {
      otherGrams += g;
      continue;
    }
    const hit =
      (id === undefined ? undefined : index.equivalent.get(id)) ??
      (cat === undefined ? undefined : index.category.get(cat));
    if (hit && hit.grams > 0) {
      portions[hit.bucket] = (portions[hit.bucket] ?? 0) + g / hit.grams;
      bucketedGrams += g;
    } else unverifiedGrams += g;
  }
  return { portions, bucketedGrams, otherGrams, unverifiedGrams };
}

/**
 * Per-serving exchange portions of a recipe, per bucket. An ingredient that is one of the plan's
 * equivalents counts against that equivalent's grams (first group in plan order); otherwise its
 * category's bucket counts it against the median equivalent grams of that bucket. `other` grams are
 * ignored; anything else is `unverifiedGrams`.
 */
export function recipePortions(
  recipe: PlannerRecipe,
  rules: PlanRulesContent,
  buckets: readonly Bucket[],
  categoryOfFood: CategoryOf,
): RecipePortions {
  return portionsWith(portionIndex(rules, buckets, categoryOfFood), recipe);
}
