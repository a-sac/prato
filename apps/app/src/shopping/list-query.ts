/**
 * The shared list as a Query entry (spec 042d). The key starts with `shopping`, not `me`, so the
 * session watch drops it on any identity change. Polled every 3 s while the tab is visible and no
 * write is in flight or waiting (the poll must not undo an optimistic overlay).
 */
import { queryOptions } from '@tanstack/react-query';
import { ShoppingLoadError } from './list-api.ts';
import type { ShoppingApi, ShoppingBody } from './list-api.ts';

export const shoppingKey = ['shopping', 'list'] as const;
export const LIST_POLL_MS = 3_000;

/**
 * `snapshot` is the last answer kept on the phone (042f): shown when the read fails for lack of
 * a connection and nothing is cached yet. A later poll or reconnect replaces it.
 */
export function shoppingQuery(
  api: ShoppingApi,
  busy: () => boolean,
  snapshot: () => Promise<ShoppingBody | null> = () => Promise.resolve(null),
) {
  return queryOptions({
    queryKey: shoppingKey,
    queryFn: async () => {
      try {
        return await api.get();
      } catch (e) {
        if (e instanceof ShoppingLoadError && e.status === 0) {
          const kept = await snapshot();
          if (kept) return kept;
        }
        throw e;
      }
    },
    networkMode: 'always',
    staleTime: 1_000,
    refetchInterval: () => (busy() ? false : LIST_POLL_MS),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
