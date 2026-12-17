import type { FoodSuggestion } from '@prato/domain';
import { useEffect, useState } from 'react';

/** What the editor asks of the catalog; built inside the lazy `food-index` chunk. */
export interface FoodLookup {
  /** At most 8, best first; `[]` below 2 characters. */
  suggest(query: string): readonly FoodSuggestion[];
  /** The food the server will link for exactly this name. */
  match(name: string): FoodSuggestion | undefined;
  food(id: string): FoodSuggestion | undefined;
}

let loading: Promise<FoodLookup | undefined> | undefined;

/** Loads the index and the combobox chunk once; a failure leaves the plain text fields and is retried on the next use. */
function load(): Promise<FoodLookup | undefined> {
  loading ??= Promise.all([import('./food-index'), import('@/components/food-combobox')])
    .then(([m]) => m.foodLookup)
    .catch(() => {
      loading = undefined; // not memoised: the next use retries
      return undefined;
    });
  return loading;
}

/** `undefined` until the lazy chunks are in (and for good if they fail): rows then behave as in 026c/026e. */
export function useFoodIndex(): FoodLookup | undefined {
  const [index, setIndex] = useState<FoodLookup | undefined>();
  useEffect(() => {
    let live = true;
    void load().then((i) => {
      if (live) setIndex(i);
    });
    return () => {
      live = false;
    };
  }, []);
  return index;
}
