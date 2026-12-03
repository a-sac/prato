import type { PlanRulesContent } from '../plan-rules/types';
import { matchedBy } from '../planner/eligible';
import { FIT_EPSILON } from '../planner/bounds';
import type { Bucket, SlotNeeds } from '../planner/needs';
import type { Eater } from '../planner/types';
import { SENSITIVITIES, type Sensitivity } from '../sensitivities';
import { MAX_COMPONENTS } from './bounds';
import { kitchenRound, kitchenStep, nextKitchenAmount } from './round';

/** A personal component with its private bucket accounting. */
export interface FilledComponent {
  readonly bucket: number;
  readonly foodId: string;
  /** Kitchen-rounded grams. */
  readonly grams: number;
  /** `grams` in exchange portions of the chosen equivalent. */
  readonly portions: number;
  /** One kitchen step at `grams`, in portions: the rounding allowance above `band.hi`. */
  readonly slack: number;
}

export interface FillInput {
  readonly rules: PlanRulesContent;
  readonly buckets: readonly Bucket[];
  readonly needs: SlotNeeds;
  /** Per-serving recipe portions per bucket (030's `recipePortions(...).portions`). */
  readonly portions: readonly number[];
  readonly scale: number;
  readonly avoid: ReadonlySet<string>;
  /** Food ids that are already recipe ingredients (preferred: "um pouco mais de frango"). */
  readonly recipeFoods: ReadonlySet<string>;
  /**
   * The food catalog (id → exchange category). Only catalog foods can be a component: a plan's
   * `foodId` is free text, and components are household-scoped (fail closed on unknown ids).
   */
  readonly categoryOfFood: Readonly<Record<string, unknown>>;
}

/** Kitchen step-ups allowed to reach `band.lo`; past this the bucket gets nothing (`below`). */
const MAX_STEP_UPS = 8;

interface Choice {
  readonly foodId: string;
  readonly grams: number;
}

/**
 * The first usable equivalent of the bucket's groups in plan order, preferring a recipe food. An
 * equivalent whose `foodId` is not a catalog food is unusable (never copied to the household).
 */
function pickEquivalent(input: FillInput, bucket: Bucket): Choice | null {
  let first: Choice | null = null;
  for (const id of bucket.groups) {
    const group = input.rules.groups.find((g) => g.id === id);
    for (const e of group?.equivalents ?? []) {
      if (e.foodId === undefined || input.avoid.has(e.foodId)) continue;
      if (!Object.hasOwn(input.categoryOfFood, e.foodId)) continue;
      if (!Number.isFinite(e.grams) || e.grams <= 0) continue;
      const p = { foodId: e.foodId, grams: e.grams };
      if (input.recipeFoods.has(e.foodId)) return p;
      first ??= p;
    }
  }
  return first;
}

/**
 * Personal components for the buckets left below their band at 030's scale (AC4). At most
 * `MAX_COMPONENTS`, largest gap first (ties in bucket order). Each aims at the slot's need, is
 * rounded to a kitchen step and never ends below `band.lo` (safety 3); it ends at most one kitchen
 * step above `band.hi`. A bucket with no usable equivalent gets nothing (compliance shows `below`).
 * Recipe ingredients are never removed or replaced.
 */
export function fillGaps(input: FillInput): readonly FilledComponent[] {
  const gaps: { bucket: number; gap: number }[] = [];
  input.needs.needs.forEach((n, b) => {
    const eaten = input.scale * (input.portions[b] ?? 0);
    const gap = n.band.lo - eaten;
    if (n.need > 0 && gap > FIT_EPSILON) gaps.push({ bucket: b, gap });
  });
  gaps.sort((a, b) => b.gap - a.gap || a.bucket - b.bucket);
  const out: FilledComponent[] = [];
  for (const { bucket: b } of gaps.slice(0, MAX_COMPONENTS)) {
    const bucket = input.buckets[b];
    const n = input.needs.needs[b];
    if (!bucket || !n) continue;
    const pick = pickEquivalent(input, bucket);
    if (!pick) continue;
    const eaten = input.scale * (input.portions[b] ?? 0);
    let grams = kitchenRound((n.need - eaten) * pick.grams, 'g');
    // Bounded: rounding is at most half a step short, so a few steps always suffice for valid rules.
    for (let i = 0; i < MAX_STEP_UPS && eaten + grams / pick.grams < n.band.lo - FIT_EPSILON; i++)
      grams = nextKitchenAmount(grams);
    if (!(grams > 0) || eaten + grams / pick.grams < n.band.lo - FIT_EPSILON) continue;
    out.push({
      bucket: b,
      foodId: pick.foodId,
      grams,
      portions: grams / pick.grams,
      slack: kitchenStep(grams) / pick.grams,
    });
  }
  return out;
}

/**
 * Food ids among the plan's equivalents that must never be a personal component: excluded foods
 * (ADR-035), foods hitting any of the person's sensitivities (any level, so a component never adds
 * a `smallOk` dish to the weekly cap) and foods without an allergen entry (fail closed).
 */
export function componentAvoid(
  rules: PlanRulesContent,
  person: Pick<Eater, 'sensitivities' | 'excludedFoodIds'>,
  containsOfFood: Readonly<Record<string, readonly Sensitivity[]>>,
): readonly string[] {
  const hits = new Set(person.sensitivities.flatMap((s) => matchedBy(s.id)));
  const excluded = new Set(person.excludedFoodIds);
  const out = new Set<string>();
  for (const g of rules.groups)
    for (const e of g.equivalents) {
      const id = e.foodId;
      if (id === undefined) continue;
      const contains = Object.hasOwn(containsOfFood, id)
        ? (containsOfFood[id] ?? SENSITIVITIES)
        : SENSITIVITIES;
      if (excluded.has(id) || contains.some((c) => hits.has(c))) out.add(id);
    }
  return [...out].sort();
}
