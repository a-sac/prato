import type { DayContext, PersonId } from '../context/types';
import { mealCells } from '../planner/cells';
import { generateWeek, type GenerateResult } from '../planner/generate';
import { leftoverRoot } from '../planner/leftovers';
import type { CarryRoot, FixedMeal, PlannedMeal, PlannerInput } from '../planner/types';
import type { WeekDoc } from './types';

type Prev = Pick<WeekDoc, 'meals' | 'ahead'>;

const byKeyOf = (meals: readonly PlannedMeal[]) => new Map(meals.map((m) => [m.key, m]));

/**
 * The cooks of the week before that its meals ahead come from (032e), sorted by key: what the next
 * week stores as `carryIn` and resolves carried leftovers through. A meal ahead whose chain does not
 * end at a fresh cook of that week is left out.
 */
export function carryRootsOf(prev: Prev): CarryRoot[] {
  const byKey = byKeyOf([...prev.meals, ...(prev.ahead ?? [])]);
  const roots = new Map<string, CarryRoot>();
  const aheadEaters = new Map<string, Set<PersonId>>();
  for (const m of prev.ahead ?? []) {
    const root = leftoverRoot(m, byKey);
    if (!root || root.key === m.key || root.recipeId === null) continue;
    if (!prev.meals.some((x) => x.key === root.key)) continue;
    roots.set(root.key, {
      key: root.key,
      date: root.date,
      meal: root.meal,
      eaters: [...root.eaters],
      recipeId: root.recipeId,
    });
    const who = aheadEaters.get(root.key) ?? new Set<PersonId>();
    for (const id of m.eaters) who.add(id);
    aheadEaters.set(root.key, who);
  }
  return [...roots.values()]
    .map((c) => ({ ...c, aheadEaters: [...(aheadEaters.get(c.key) ?? [])].sort() }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * What a week takes over from the week before (032e AC10): each meal ahead whose key is still one
 * of this week's cells (same kind and eaters) becomes a fixed leftover of its cook, resolved through
 * `carryIn`. An unmatched one is dropped (bought, not planned: a leftover for 045/050). `prev` is
 * the stored week before, or `null`.
 */
export function carryFrom(
  prev: Prev | null,
  days: readonly DayContext[],
): { readonly carryIn: readonly CarryRoot[]; readonly fixed: readonly FixedMeal[] } {
  if (!prev?.ahead || prev.ahead.length === 0) return { carryIn: [], fixed: [] };
  const carryIn = carryRootsOf(prev);
  const roots = new Set(carryIn.map((c) => c.key));
  const cells = new Map(mealCells(days).map((c) => [c.key, c]));
  const byKey = byKeyOf([...prev.meals, ...prev.ahead]);
  const fixed: FixedMeal[] = [];
  for (const m of prev.ahead) {
    const cell = cells.get(m.key);
    const root = leftoverRoot(m, byKey);
    if (
      !cell ||
      !root ||
      !roots.has(root.key) ||
      m.recipeId === null ||
      cell.kind !== m.kind ||
      cell.eaters.length !== m.eaters.length ||
      !cell.eaters.every((id, i) => m.eaters[i] === id)
    )
      continue;
    fixed.push({ key: m.key, recipeId: m.recipeId, leftoverOf: root.key });
  }
  return { carryIn, fixed };
}

/**
 * The week before's carried leftovers the planner can still resolve (032e). A cook whose recipe is
 * no longer offered (archived since) or whose eaters are no longer all members is dropped with its
 * leftovers, which are then cooked fresh, so the week before never blocks this one.
 */
export function offeredCarry(
  carry: ReturnType<typeof carryFrom>,
  offer: { readonly recipeIds: ReadonlySet<string>; readonly memberIds: readonly PersonId[] },
): ReturnType<typeof carryFrom> {
  const carryIn = carry.carryIn.filter(
    (c) => offer.recipeIds.has(c.recipeId) && c.eaters.every((id) => offer.memberIds.includes(id)),
  );
  const roots = new Set(carryIn.map((c) => c.key));
  const fixed = carry.fixed.filter(
    (f) => offer.recipeIds.has(f.recipeId) && f.leftoverOf !== undefined && roots.has(f.leftoverOf),
  );
  return { carryIn, fixed };
}

/**
 * `generateWeek` with carried leftovers (032e): a carried leftover the week can no longer take (a
 * new allergy, someone who now declines leftovers, a shorter fridge time) is dropped and the week
 * generated again, so the week before's changes never block this one. Other refusals and invalid
 * input are returned as they are. Server-only, like `generateWeek`'s refusal. `generate` is
 * `generateWeek` (injectable so a server test can observe every input).
 */
export function generateCarried(
  input: PlannerInput,
  generate: (input: PlannerInput) => GenerateResult = generateWeek,
): GenerateResult {
  let fixed = input.fixed;
  for (;;) {
    const r = generate({ ...input, fixed });
    if (r.ok || r.error !== 'fixedViolates') return r;
    const refused = new Set([...r.issues, ...Object.values(r.personal).flat()].map((i) => i.path));
    const carried = new Set((input.carryIn ?? []).map((c) => c.key));
    const kept = fixed.filter(
      (f, i) =>
        !(
          refused.has(`fixed[${String(i)}]`) &&
          f.leftoverOf !== undefined &&
          carried.has(f.leftoverOf)
        ),
    );
    if (kept.length === fixed.length) return r;
    fixed = kept;
  }
}

/**
 * Whether the week before changed its meals ahead after this week was generated (032e AC10): its
 * cooks differ from this week's `carryIn` snapshot, or a carried leftover of this week is no longer
 * one of its meals ahead (same key, cook and dish). Then the week should be generated again.
 * Per viewer (ADR-042): only cooks whose meals ahead `viewer` eats (the `aheadEaters` snapshot,
 * not the cook's eaters) and carried leftovers `viewer` eats count, so a change to another member's
 * own cells, or to a shared cook whose only leftover ahead is theirs (whose dish may be hidden),
 * never shows as drift to them.
 */
export function carryDrift(
  prev: Prev | null,
  doc: Pick<WeekDoc, 'meals' | 'carryIn'>,
  viewer: PersonId,
): boolean {
  const mine = (c: CarryRoot) => (c.aheadEaters ?? c.eaters).includes(viewer);
  // Compared without `aheadEaters`, which names who else eats a leftover ahead.
  const seen = (roots: readonly CarryRoot[]) =>
    JSON.stringify(
      roots.filter(mine).map((c) => [c.key, c.date, c.meal, c.eaters, c.recipeId] as const),
    );
  const now = prev ? carryRootsOf(prev) : [];
  if (seen(now) !== seen(doc.carryIn ?? [])) return true;
  const roots = new Set((doc.carryIn ?? []).map((c) => c.key));
  const ahead = prev?.ahead ?? [];
  const byKey = byKeyOf([...(prev?.meals ?? []), ...ahead]);
  return doc.meals.some(
    (m) =>
      m.leftoverOf !== null &&
      m.eaters.includes(viewer) &&
      roots.has(m.leftoverOf) &&
      !ahead.some(
        (a) =>
          a.key === m.key &&
          a.recipeId === m.recipeId &&
          leftoverRoot(a, byKey)?.key === m.leftoverOf,
      ),
  );
}
