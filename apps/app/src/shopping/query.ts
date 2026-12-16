/**
 * The household's product rows as a Query entry (spec 041d). Keys start with `products`, not `me`,
 * so the session watch drops them on any identity change.
 */
import { queryOptions } from '@tanstack/react-query';
import type { HouseholdProduct } from '@prato/domain';
import { ProductsLoadError } from './api.ts';
import type { ProductsApi } from './api.ts';

export const productsKey = ['products'] as const;

/** Product rows kept on the phone (042f): the fallback of a read that failed for lack of a connection. */
export interface KeptProducts {
  load: () => Promise<HouseholdProduct[] | null>;
  save: (rows: readonly HouseholdProduct[]) => void;
}

export function productListQuery(api: ProductsApi, kept?: KeptProducts) {
  return queryOptions({
    queryKey: [...productsKey, 'list'] as const,
    queryFn: async () => {
      try {
        const rows = await api.list();
        kept?.save(rows);
        return rows;
      } catch (e) {
        if (kept && e instanceof ProductsLoadError && e.status === 0) {
          const rows = await kept.load();
          if (rows) return rows;
        }
        throw e;
      }
    },
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
