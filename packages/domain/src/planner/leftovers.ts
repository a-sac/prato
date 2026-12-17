import { QUICK_MAX_MINUTES } from '../context/bounds';
import type { CookingRhythm, Meal, PersonId } from '../context/types';
import { daysBetween, weekdayOf, type IsoDate } from '../dates';
import { FROZEN_MAX_DAYS, PLANNER_QUOTAS } from './bounds';
import type { Eater, MealCell } from './types';

/** One fresh cook and the reheated meals it covers (032a). */
export interface LeftoverGroup {
  readonly source: string;
  /** Leftover cell keys, in chronological (cell) order. */
  readonly leftovers: readonly string[];
}

export interface LeftoverPlan {
  /** Cells that may be planned as leftovers (AC1), in cell order. */
  readonly candidates: readonly string[];
  /** Sources with at least one leftover (AC2), in cell order. */
  readonly groups: readonly LeftoverGroup[];
}

type Dated = Pick<MealCell, 'date' | 'meal'>;

/** `useFreezer` is read as `=== true`: anything else (an unvalidated string, say) is "no freezer". */
type FreezerRhythm = Pick<CookingRhythm, 'fridgeDays'> & { readonly useFreezer: unknown };

/** `a` is strictly before `b`: an earlier date, or lunch then dinner on the same date. */
export const isEarlier = (a: Dated, b: Dated): boolean =>
  a.date < b.date || (a.date === b.date && a.meal === 'lunch' && b.meal === 'dinner');

/** Most days a leftover may be eaten after its cook: the fridge days, or the freezer's limit. */
export const maxLeftoverAge = (rhythm: FreezerRhythm): number =>
  rhythm.useFreezer === true ? Math.max(FROZEN_MAX_DAYS, rhythm.fridgeDays) : rhythm.fridgeDays;

/** Who accepts leftovers, from the planner eaters only (absent = `true`; unknown = no, fail closed). */
export function acceptsOf(eaters: readonly Eater[]): (memberId: PersonId) => boolean {
  const yes = new Set(eaters.filter((e) => e.acceptsLeftovers !== false).map((e) => e.memberId));
  return (id) => yes.has(id);
}

/**
 * Which cells are planned as reheated leftovers and from which cook (032a AC1/AC2). Pure and blind
 * to anyone's diet: it reads the cells, the household rhythm and who accepts leftovers, nothing
 * else. A candidate needs every eater to accept and is a lunch box, a quick or no-time cell, a
 * `cookOnceEatTwice` lunch, an `everyFewDays` non-cook day or a `batch` non-batch weekday. Sources
 * are the other home cells with cooking time (never a lunch box, never `fixed`). Candidates, in
 * chronological order, take an earlier source that every one of their eaters ate, within the fridge
 * days (or the freezer's limit) and below `maxLeftovers` dependents: the fewest dependents, then the
 * latest source, then the smaller key. A candidate with no source stays fresh, and when it has
 * cooking time (not a lunch box) it is a source for later candidates; a leftover never is (no chains).
 * Cells in `ahead` (032e: the days after the week, after every cell of it) are candidates only,
 * never sources: one with no source is simply not planned.
 */
export function leftoverPlan(
  cells: readonly MealCell[],
  rhythm: CookingRhythm,
  accepts: (memberId: PersonId) => boolean,
  fixed: ReadonlySet<string> = new Set(),
  ahead: ReadonlySet<string> = new Set(),
): LeftoverPlan {
  const first = cells[0]?.date;
  const isCandidate = (c: MealCell): boolean => {
    if (fixed.has(c.key) || c.eaters.length === 0 || !c.eaters.every(accepts)) return false;
    if (c.kind === 'lunchbox' || c.minutes <= QUICK_MAX_MINUTES) return true;
    switch (rhythm.kind) {
      case 'cookOnceEatTwice':
        return c.meal === 'lunch';
      case 'everyFewDays':
        return first !== undefined && daysBetween(first, c.date) % 2 === 1;
      case 'batch':
        return !rhythm.batchDays.includes(weekdayOf(c.date));
      default:
        return false;
    }
  };
  const candidates = cells.filter(isCandidate);
  const isCand = new Set(candidates.map((c) => c.key));
  // 032e: a cell of the days ahead (next week) is only ever a leftover of this week's cooks.
  const canSource = (c: MealCell): boolean =>
    !fixed.has(c.key) && !ahead.has(c.key) && c.kind !== 'lunchbox' && c.minutes > 0;
  const indexed = cells.map((c, i) => ({ c, i }));
  const sources = indexed.filter(({ c }) => !isCand.has(c.key) && canSource(c));
  const limit = maxLeftoverAge(rhythm);
  const deps = new Map<string, string[]>();
  // Chronological (stable), so a fresh candidate joins the pool before any later candidate looks.
  const byTime = [...indexed].sort((x, y) =>
    isEarlier(x.c, y.c) ? -1 : isEarlier(y.c, x.c) ? 1 : 0,
  );
  for (const { c, i: ci } of byTime) {
    if (!isCand.has(c.key)) continue;
    let best: { key: string; i: number; n: number } | undefined;
    for (const { c: s, i } of sources) {
      if (!isEarlier(s, c) || !c.eaters.every((id) => s.eaters.includes(id))) continue;
      if (daysBetween(s.date, c.date) > limit) continue;
      const n = deps.get(s.key)?.length ?? 0;
      if (n >= PLANNER_QUOTAS.maxLeftovers) continue;
      if (
        !best ||
        n < best.n ||
        (n === best.n && (i > best.i || (i === best.i && s.key < best.key)))
      )
        best = { key: s.key, i, n };
    }
    if (best) deps.set(best.key, [...(deps.get(best.key) ?? []), c.key]);
    // A candidate cooked fresh feeds later candidates (AC1); a leftover never does.
    else if (canSource(c)) sources.push({ c, i: ci });
  }
  return {
    candidates: candidates.map((c) => c.key),
    groups: [...sources]
      .sort((x, y) => x.i - y.i)
      .flatMap(({ c }) => {
        const leftovers = deps.get(c.key);
        return leftovers ? [{ source: c.key, leftovers }] : [];
      }),
  };
}

interface Linked {
  readonly key: string;
  readonly leftoverOf: string | null;
}

/**
 * The fresh cook a leftover chain starts from, walking `leftoverOf` (a leftover of a leftover is as
 * old as the first cook). `undefined` when a link is missing or the chain loops.
 */
export function leftoverRoot<M extends Linked>(m: M, byKey: ReadonlyMap<string, M>): M | undefined {
  const seen = new Set<string>([m.key]);
  let cur = m;
  while (cur.leftoverOf !== null) {
    if (seen.has(cur.leftoverOf)) return undefined;
    seen.add(cur.leftoverOf);
    const next = byKey.get(cur.leftoverOf);
    if (!next) return undefined;
    cur = next;
  }
  return cur;
}

const indexByKey = <M extends Linked>(meals: readonly M[]): Map<string, M> => {
  const byKey = new Map<string, M>();
  for (const m of meals) if (!byKey.has(m.key)) byKey.set(m.key, m);
  return byKey;
};

/**
 * Every meal's `cooksFor`, aligned with `meals` and derived from `leftoverOf` alone (032a AC5): a
 * fresh or unfilled cell covers itself and every leftover whose chain root it is (in `meals` order),
 * a leftover covers nothing. A leftover with a broken or looping chain is in no one's list.
 */
export function cooksForOf(meals: readonly Linked[]): readonly (readonly string[])[] {
  const byKey = indexByKey(meals);
  const covered = new Map<string, string[]>();
  for (const m of meals) {
    if (m.leftoverOf === null) continue;
    const root = leftoverRoot(m, byKey);
    if (root) covered.set(root.key, [...(covered.get(root.key) ?? []), m.key]);
  }
  return meals.map((m) => (m.leftoverOf === null ? [m.key, ...(covered.get(m.key) ?? [])] : []));
}

/**
 * Where a reheated meal is kept (032a AC5): `fridge` within the fridge days; `frozen` past them when
 * the household uses the freezer, the dish `freezes` and it is at most `FROZEN_MAX_DAYS` old;
 * otherwise `expired` (never valid to plan).
 */
export type LeftoverState = 'fridge' | 'frozen' | 'expired';

export function leftoverState(age: number, rhythm: FreezerRhythm, freezes: boolean): LeftoverState {
  if (age <= rhythm.fridgeDays) return 'fridge';
  if (rhythm.useFreezer === true && freezes && age <= FROZEN_MAX_DAYS) return 'frozen';
  return 'expired';
}

export interface LeftoverInfo {
  readonly root: { readonly key: string; readonly date: IsoDate; readonly meal: Meal };
  readonly state: LeftoverState;
}

/**
 * Where a leftover comes from, for labels (032d) and reminders (053); `null` when not one.
 * `freezes` is whether the leftover's dish carries the `freezes` tag.
 */
export function leftoverInfo<M extends Linked & Dated>(
  meal: M,
  meals: readonly M[],
  rhythm: FreezerRhythm,
  freezes: boolean,
): LeftoverInfo | null {
  if (meal.leftoverOf === null) return null;
  const root = leftoverRoot(meal, indexByKey(meals));
  if (!root || root.key === meal.key) return null;
  return {
    root: { key: root.key, date: root.date, meal: root.meal },
    state: leftoverState(daysBetween(root.date, meal.date), rhythm, freezes),
  };
}
