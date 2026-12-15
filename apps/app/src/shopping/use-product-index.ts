import type { HouseholdProduct, ProductIndex, SeasonalCalendar } from '@prato/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';

type Build = (household: readonly HouseholdProduct[]) => ProductIndex;
interface Loaded {
  build: Build;
  calendar: SeasonalCalendar;
}

let loading: Promise<Loaded | undefined> | undefined;
const NO_ROWS: readonly HouseholdProduct[] = [];
// Callers on one screen share the same rows array: build the index once per rows value.
const built = new WeakMap<readonly HouseholdProduct[], ProductIndex>();
function buildOnce(build: Build, rows: readonly HouseholdProduct[]): ProductIndex {
  let index = built.get(rows);
  if (!index) {
    index = build(rows);
    built.set(rows, index);
  }
  return index;
}

/** Loads the index and the combobox chunk once; a failure is retried on the next use. */
function load(): Promise<Loaded | undefined> {
  loading ??= Promise.all([import('./product-index'), import('@/components/food-combobox')])
    .then(([m]) => ({ build: m.buildProductIndex, calendar: m.seasonalCalendar }))
    .catch(() => {
      loading = undefined;
      return undefined;
    });
  return loading;
}

/**
 * The merged product index, or `undefined` until the lazy chunk is in (and for good if it fails):
 * callers then add typed text through the server. `failed` is set once a load attempt failed and
 * `retry` runs another one.
 */
export function useProductIndexState(rows: readonly HouseholdProduct[] | undefined): {
  index: ProductIndex | undefined;
  /** The seasonal calendar from the same lazy chunk (spec 047b). */
  calendar: SeasonalCalendar | undefined;
  failed: boolean;
  retry: () => void;
} {
  const [loaded, setLoaded] = useState<Loaded | undefined>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void load().then((l) => {
      if (!live) return;
      if (l) {
        setLoaded(l);
        setFailed(false);
      } else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [attempt]);
  const index = useMemo(
    () => (loaded ? buildOnce(loaded.build, rows ?? NO_ROWS) : undefined),
    [loaded, rows],
  );
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  return { index, calendar: loaded?.calendar, failed, retry };
}

export function useProductIndex(
  rows: readonly HouseholdProduct[] | undefined,
): ProductIndex | undefined {
  return useProductIndexState(rows).index;
}
