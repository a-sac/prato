import type { HouseholdProduct, ProductIndex } from '@prato/domain';
import { useEffect, useMemo, useState } from 'react';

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
 * callers then add typed text through the server.
 */
export function useProductIndex(
  rows: readonly HouseholdProduct[] | undefined,
): ProductIndex | undefined {
  const [build, setBuild] = useState<Build | undefined>();
  useEffect(() => {
    let live = true;
    void load().then((b) => {
      if (live && b) setBuild(() => b);
    });
    return () => {
      live = false;
    };
  }, []);
  return useMemo(() => (build ? build(rows ?? []) : undefined), [build, rows]);
}
