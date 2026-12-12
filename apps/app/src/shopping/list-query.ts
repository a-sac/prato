/**
 * The shared list as a Query entry (spec 042d). The key starts with `shopping`, not `me`, so the
 * session watch drops it on any identity change. Polled every 3 s while the tab is visible and no
 * write is in flight or waiting (the poll must not undo an optimistic overlay).
 */
import { queryOptions } from '@tanstack/react-query';
import type { ShoppingApi } from './list-api.ts';

export const shoppingKey = ['shopping', 'list'] as const;
export const LIST_POLL_MS = 3_000;

export function shoppingQuery(api: ShoppingApi, busy: () => boolean) {
  return queryOptions({
    queryKey: shoppingKey,
    queryFn: () => api.get(),
    networkMode: 'always',
    staleTime: 1_000,
    refetchInterval: () => (busy() ? false : LIST_POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
