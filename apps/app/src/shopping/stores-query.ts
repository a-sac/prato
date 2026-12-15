/** The household's stores as a Query entry (spec 060d). Cleared with the cache on identity change. */
import { queryOptions } from '@tanstack/react-query';
import type { StoresApi } from './stores-api.ts';

export const storesKey = ['stores'] as const;

export function storeListQuery(api: StoresApi) {
  return queryOptions({
    queryKey: [...storesKey, 'list'] as const,
    queryFn: () => api.list(),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
