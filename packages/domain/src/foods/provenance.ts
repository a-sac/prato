import type { Food, FoodSourceId } from './types';

export interface FoodProvenance {
  readonly source: FoodSourceId;
  readonly version: string;
  readonly code: string;
  /** True when the chosen source's row is an approximate (proxy) match. */
  readonly estimate: boolean;
}

/** Where a food's values come from. Reads only the note of the source actually used. */
export function foodProvenance(food: Food): FoodProvenance {
  const { source, version, code } = food.source;
  return { source, version, code, estimate: food.refNotes?.[source]?.match === 'approx' };
}
