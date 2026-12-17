import { FIT_EPSILON, PORTION_SCALE, TRACE_PORTIONS, UNVERIFIED_SHARE } from './bounds';
import type { RecipePortions, SlotNeeds } from './needs';
import type { Gap } from './types';

export type Fit =
  | { readonly ok: false }
  | {
      readonly ok: true;
      readonly scale: number;
      readonly gaps: readonly Gap[];
      readonly score: number;
      /**
       * Unmapped slot groups, > 10% unverified grams, an unmeasured food ingredient or no measured
       * mass at all: kept, scored down, shown privately.
       */
      readonly unverified: boolean;
    };

/** Penalty per bucket left below its band (031 fills it from the plan's equivalents). */
const GAP_PENALTY = 0.1;
/** Unverified fits keep half their score. */
const UNVERIFIED_FACTOR = 0.5;

/** Scales ordered for tie-breaking: nearest to 1 first, then smaller. */
const SCALES_BY_PREFERENCE = [...PORTION_SCALE].sort(
  (a, b) => Math.abs(a - 1) - Math.abs(b - 1) || a - b,
);

/**
 * `true` iff eating `scale` servings exceeds some bucket's band (traces in unlisted buckets ignored).
 * `base` (032f) adds fixed portions per bucket on top, eaten at scale 1: the meal's extras.
 */
export function exceeds(
  portions: readonly number[],
  needs: SlotNeeds,
  scale: number,
  base?: readonly number[],
): boolean {
  let b = 0;
  for (const n of needs.needs) {
    const x = base ? scale * (portions[b] ?? 0) + (base[b] ?? 0) : scale * (portions[b] ?? 0);
    b += 1;
    if (n.need === 0 && x < TRACE_PORTIONS) continue;
    if (x > n.band.hi + FIT_EPSILON) return true;
  }
  return false;
}

/**
 * Exact gaps and the AC4 score of `scale` servings (no excess check). 030b scores meals built from
 * the plan's own equivalents with it at scale 1.
 */
export function scoreAt(
  portions: readonly number[],
  needs: SlotNeeds,
  scale: number,
  unverified: boolean,
  base?: readonly number[],
): { readonly gaps: readonly Gap[]; readonly score: number } {
  const gaps: Gap[] = [];
  let dev = 0;
  let listed = 0;
  let b = 0;
  for (const n of needs.needs) {
    const x = base ? scale * (portions[b] ?? 0) + (base[b] ?? 0) : scale * (portions[b] ?? 0);
    if (x < n.band.lo) gaps.push({ bucket: b, portions: n.band.lo - x });
    if (n.need > 0) {
      dev += Math.min(1, Math.abs(x - n.need) / n.need);
      listed += 1;
    }
    b += 1;
  }
  const raw = 1 - (listed === 0 ? 0 : dev / listed) - GAP_PENALTY * gaps.length;
  return { gaps, score: Math.min(1, Math.max(0, raw)) * (unverified ? UNVERIFIED_FACTOR : 1) };
}

/**
 * `true` when a recipe's portions are unreliable for a slot: unmapped slot groups, > 10% unverified
 * grams, an unmeasured food ingredient or no measured mass at all. 031 recomputes it on read.
 */
export function isUnverified(r: RecipePortions, needs: Pick<SlotNeeds, 'unmapped'>): boolean {
  const total = r.bucketedGrams + r.otherGrams + r.unverifiedGrams;
  return (
    needs.unmapped ||
    r.unmeasured > 0 ||
    total === 0 ||
    r.unverifiedGrams > UNVERIFIED_SHARE * total
  );
}

/**
 * The best portion scale of a recipe for a slot. Not `ok` when every scale in `PORTION_SCALE`
 * exceeds some bucket's band (the plan's maximums are hard). Deficits are reported as exact `gaps`,
 * never dropped.
 */
export function fitRecipe(r: RecipePortions, needs: SlotNeeds): Fit {
  const unverified = isUnverified(r, needs);
  let best: { scale: number; gaps: readonly Gap[]; score: number } | undefined;
  // Plain loops: this runs for every (eater, recipe, slot) the planner considers.
  for (const s of SCALES_BY_PREFERENCE) {
    if (exceeds(r.portions, needs, s)) continue;
    const at = scoreAt(r.portions, needs, s, unverified);
    if (!best || at.score > best.score + FIT_EPSILON) best = { scale: s, ...at };
  }
  if (!best) return { ok: false };
  return { ok: true, scale: best.scale, gaps: best.gaps, score: best.score, unverified };
}

/**
 * The best scale of a main recipe when the meal also has extras (032f, a starter soup or a dessert):
 * the main at the scale plus every extra at one serving, against the slot band. Not `ok` when no
 * scale keeps every bucket within its maximum (safety 3). Unverified when any part is.
 */
export function fitWithExtras(
  main: RecipePortions,
  extras: readonly RecipePortions[],
  needs: SlotNeeds,
): Fit {
  if (extras.length === 0) return fitRecipe(main, needs);
  const base = needs.needs.map((_, b) => extras.reduce((s, e) => s + (e.portions[b] ?? 0), 0));
  const unverified = isUnverified(main, needs) || extras.some((e) => isUnverified(e, needs));
  let best: { scale: number; gaps: readonly Gap[]; score: number } | undefined;
  for (const s of SCALES_BY_PREFERENCE) {
    if (exceeds(main.portions, needs, s, base)) continue;
    const at = scoreAt(main.portions, needs, s, unverified, base);
    if (!best || at.score > best.score + FIT_EPSILON) best = { scale: s, ...at };
  }
  if (!best) return { ok: false };
  return { ok: true, scale: best.scale, gaps: best.gaps, score: best.score, unverified };
}
