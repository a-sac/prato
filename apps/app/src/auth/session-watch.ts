/**
 * Watches the `me` entry while a guarded tab is mounted (spec 011b, AC3). The cache must never
 * outlive the identity it was fetched for: a sign-out (other tab, expiry, revocation) or a
 * different user on the same device clears every other query before anything else renders.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { entrarRedirect } from './continuation.ts';
import { meKey, meQuery } from './session.ts';

/** Drops every query except `me`, which already holds the new identity (or `null`). */
function clearOtherQueries(queryClient: QueryClient) {
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== meKey[0] });
}

export function useSessionWatch() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth } = router.options.context;
  const { data } = useQuery(meQuery(auth));
  const lastUserId = useRef<string | undefined>(undefined);

  useEffect(() => {
    if (data === undefined) return;
    if (data === null) {
      lastUserId.current = undefined;
      clearOtherQueries(queryClient);
      // Read once: the pending location changes while this navigation runs.
      const { resolvedLocation, location } = router.state;
      void router.navigate(entrarRedirect((resolvedLocation ?? location).href));
      return;
    }
    const previous = lastUserId.current;
    lastUserId.current = data.userId;
    if (previous !== undefined && previous !== data.userId) {
      clearOtherQueries(queryClient);
      // Re-run the guard and loaders so the route context carries the new `me`.
      void router.invalidate();
    }
  }, [data, queryClient, router]);
}
