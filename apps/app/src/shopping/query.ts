/**
 * The household's product rows as a Query entry (spec 041d). Keys start with `products`, not `me`,
 * so the session watch drops them on any identity change.
 */
import { queryOptions } from '@tanstack/react-query';
import type { ProductsApi } from './api.ts';

export const productsKey = ['products'] as const;

export function productListQuery(api: ProductsApi) {
  return queryOptions({
    queryKey: [...productsKey, 'list'] as const,
    queryFn: () => api.list(),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
