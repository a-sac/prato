import type { DayContext, Meal, PersonId } from '../context/types';
import type { IsoDate } from '../dates';
import { LUNCHBOX_MINUTES } from './bounds';
import type { CellKind, MealCell } from './types';

const MEALS: readonly Meal[] = ['lunch', 'dinner'];

export function cellKey(
  date: IsoDate,
  meal: Meal,
  kind: CellKind,
  memberId: PersonId | null,
): string {
  return `${date}:${meal}:${kind}:${memberId ?? 'all'}`;
}

/**
 * The meals to plan, from 029's shared `ResolvedWeek.days` (never the private `own` section). Per
 * date and meal, in order: one `shared` cell when two or more eat at home, else one `individual`
 * cell for a lone diner, then one `lunchbox` cell per lunch-box member. `out` members get nothing.
 */
export function mealCells(days: readonly DayContext[]): readonly MealCell[] {
  const cells: MealCell[] = [];
  for (const day of days) {
    for (const meal of MEALS) {
      const m = day.meals[meal];
      const [only] = m.diners;
      if (only !== undefined) {
        const shared = m.diners.length >= 2;
        cells.push({
          key: cellKey(day.date, meal, shared ? 'shared' : 'individual', shared ? null : only),
          date: day.date,
          meal,
          kind: shared ? 'shared' : 'individual',
          eaters: [...m.diners],
          cook: m.cook,
          minutes: m.minutes,
          packable: false,
        });
      }
      if (meal !== 'lunch') continue;
      for (const id of m.lunchboxes) {
        cells.push({
          key: cellKey(day.date, meal, 'lunchbox', id),
          date: day.date,
          meal,
          kind: 'lunchbox',
          eaters: [id],
          cook: null,
          minutes: LUNCHBOX_MINUTES,
          packable: true,
        });
      }
    }
  }
  return cells;
}
