import type { IsoDate } from '../dates';
import type { Meal, MealContext, ResolvedWeek } from './types';

export type DiffKind = 'diners' | 'lunchboxes' | 'cook' | 'minutes' | 'quick';
const KINDS: readonly DiffKind[] = ['diners', 'lunchboxes', 'cook', 'minutes', 'quick'];

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function differs(kind: DiffKind, a: MealContext, b: MealContext): boolean {
  if (kind === 'diners') return !same(a.diners, b.diners);
  if (kind === 'lunchboxes') return !same(a.lunchboxes, b.lunchboxes);
  return a[kind] !== b[kind];
}

export function diffWeeks(
  a: ResolvedWeek,
  b: ResolvedWeek,
): { date: IsoDate; meal: Meal; kinds: DiffKind[] }[] {
  const res: { date: IsoDate; meal: Meal; kinds: DiffKind[] }[] = [];
  const byDate = new Map(b.days.map((d) => [d.date, d]));
  for (const da of a.days) {
    const db = byDate.get(da.date);
    if (!db) continue;
    for (const meal of ['lunch', 'dinner'] as const) {
      const kinds = KINDS.filter((k) => differs(k, da.meals[meal], db.meals[meal]));
      if (kinds.length > 0) res.push({ date: da.date, meal, kinds });
    }
  }
  return res;
}
