import type { Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import type { PlannedMeal } from '../planner/types';
import type { ServedPart } from '../servings/cook';
import { guestParts, type GuestsInput, type MealGuests } from '../servings/guests';
import type { WeekDoc } from './types';

/**
 * The cell guests belong to at `(date, meal)`: the shared cell, else the individual cell with the
 * smallest `key` (so the choice never depends on `meals` order). A lunch box is never a home cell.
 * `null` when nobody eats at home then.
 */
export function homeCellKey(
  meals: readonly Pick<PlannedMeal, 'key' | 'date' | 'meal' | 'kind'>[],
  date: IsoDate,
  meal: Meal,
): string | null {
  const at = meals.filter((m) => m.date === date && m.meal === meal);
  const byKey = (a: { key: string }, b: { key: string }): number =>
    a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
  const pick = (kind: string) => at.filter((m) => m.kind === kind).sort(byKey)[0];
  return (pick('shared') ?? pick('individual'))?.key ?? null;
}

/**
 * The cell `viewer` may give guests to (ADR-042 edit rule): a shared cell, or their own individual
 * cell when it is the meal's home cell (never a second individual cell at the same meal). Anything
 * else, including an unknown key, is `null`.
 */
export function guestCell(
  meals: readonly PlannedMeal[],
  key: string,
  viewer: PersonId,
): PlannedMeal | null {
  const cell = meals.find((m) => m.key === key);
  if (!cell) return null;
  if (cell.kind === 'shared') return cell;
  // Guests attach to the home cell (`homeCellKey`), so only that individual cell is editable.
  return cell.kind === 'individual' &&
    cell.eaters[0] === viewer &&
    homeCellKey(meals, cell.date, cell.meal) === cell.key
    ? cell
    : null;
}

const order = (a: MealGuests, b: MealGuests): number =>
  a.date < b.date ? -1 : a.date > b.date ? 1 : a.meal === b.meal ? 0 : a.meal === 'lunch' ? -1 : 1;

/**
 * Sets (or with `null` removes) the guests of the meal `cell` is at. Entries stay sorted; no other
 * field changes (approvals stay). The key is absent when no guests are left.
 */
export function setGuests(
  doc: WeekDoc,
  cell: Pick<PlannedMeal, 'date' | 'meal'>,
  input: GuestsInput | null,
): WeekDoc {
  const { guests: old, ...rest } = doc;
  const kept = (old ?? []).filter((g) => g.date !== cell.date || g.meal !== cell.meal);
  const next =
    input === null ? kept : [...kept, { date: cell.date, meal: cell.meal, ...input }].sort(order);
  return next.length === 0 ? rest : { ...rest, guests: next };
}

/** The entries from `today` on that still have a home cell in `meals` (regenerate keeps these). */
export function carryGuests(
  prev: readonly MealGuests[] | undefined,
  meals: readonly Pick<PlannedMeal, 'key' | 'date' | 'meal' | 'kind'>[],
  today: IsoDate,
): MealGuests[] {
  return (prev ?? []).filter((g) => g.date >= today && homeCellKey(meals, g.date, g.meal) !== null);
}

/**
 * The served parts of one meal: the members' household servings for `key` (or one dose per eater
 * without any), then the guests of the meal when `key` is its home cell. The only way a consumer
 * builds the parts of a meal.
 */
export function partsAt(
  doc: Pick<WeekDoc, 'meals' | 'servings' | 'guests'>,
  key: string,
): ServedPart[] {
  const cell = doc.meals.find((m) => m.key === key);
  if (!cell) return [];
  const own = doc.servings.filter((s) => s.mealKey === key);
  const parts: ServedPart[] =
    own.length > 0
      ? own.map((s) => ({ scale: s.scale, components: s.components }))
      : cell.eaters.map(() => ({ scale: 1, components: [] }));
  const g = doc.guests?.find((x) => x.date === cell.date && x.meal === cell.meal);
  if (g && homeCellKey(doc.meals, g.date, g.meal) === key) parts.push(...guestParts(g));
  return parts;
}
