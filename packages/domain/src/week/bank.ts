import { bankIdOf } from '../recipes/pool';
import type { WeekDoc } from './types';

/** The distinct bank refs (027d, ADR-109) planned on the week's shared cells, sorted. */
export function bankRefsOf(doc: Pick<WeekDoc, 'meals'>): string[] {
  const refs = new Set<string>();
  for (const m of doc.meals)
    if (m.kind === 'shared' && m.recipeId !== null && bankIdOf(m.recipeId) !== null)
      refs.add(m.recipeId);
  return [...refs].sort();
}

/**
 * The week with each adopted ref replaced by its household recipe id (027d, adoption on approval).
 * Only `meals[].recipeId` changes; refs missing from `adopted` stay refs; keys that are not refs are
 * ignored, so applying it twice is a no-op.
 */
export function adoptBankRefs<D extends Pick<WeekDoc, 'meals'>>(
  doc: D,
  adopted: Readonly<Record<string, string>>,
): D {
  const target = (id: string | null): string | null => {
    if (id === null || bankIdOf(id) === null || !Object.hasOwn(adopted, id)) return id;
    return adopted[id] ?? id;
  };
  return {
    ...doc,
    meals: doc.meals.map((m) => {
      const id = target(m.recipeId);
      return id === m.recipeId ? m : { ...m, recipeId: id };
    }),
  };
}
