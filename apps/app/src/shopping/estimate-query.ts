/**
 * The week's cost estimate as a Query entry (spec 064c). It lives under the `stores` prefix so any
 * price or store edit invalidates it. `stamp` is the basket (ids and quantities), so an add, a
 * removal or "já temos" refetches and a check-off does not. Not polled; previous data stays shown.
 */
import { keepPreviousData, queryOptions } from '@tanstack/react-query';
import type { EstimateApi } from './estimate-api.ts';
import { storesKey } from './stores-query.ts';

export function estimateStamp(lines: readonly { id: string; qty: number | null }[]): string {
  return lines.map((l) => `${l.id}:${String(l.qty)}`).join(',');
}

export function estimateQuery(api: EstimateApi, start: string, stamp: string) {
  return queryOptions({
    queryKey: [...storesKey, 'estimate', start, stamp] as const,
    queryFn: () => api.get(start),
    networkMode: 'always',
    staleTime: 30_000,
    retry: false,
    placeholderData: keepPreviousData,
    refetchOnWindowFocus: false,
    refetchOnReconnect: true,
  });
}
