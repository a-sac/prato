import type { HouseholdProduct, ProductIndex } from '@prato/domain';
import { useCallback, useEffect, useMemo, useState } from 'react';

type Build = (household: readonly HouseholdProduct[]) => ProductIndex;

let loading: Promise<Build | undefined> | undefined;

/** Loads the index and the combobox chunk once; a failure is retried on the next use. */
function load(): Promise<Build | undefined> {
  loading ??= Promise.all([import('./product-index'), import('@/components/food-combobox')])
    .then(([m]) => m.buildProductIndex)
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
  failed: boolean;
  retry: () => void;
} {
  const [build, setBuild] = useState<Build | undefined>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    void load().then((b) => {
      if (!live) return;
      if (b) {
        setBuild(() => b);
        setFailed(false);
      } else setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [attempt]);
  const index = useMemo(() => (build ? build(rows ?? []) : undefined), [build, rows]);
  const retry = useCallback(() => {
    setFailed(false);
    setAttempt((n) => n + 1);
  }, []);
  return { index, failed, retry };
}

export function useProductIndex(
  rows: readonly HouseholdProduct[] | undefined,
): ProductIndex | undefined {
  return useProductIndexState(rows).index;
}
