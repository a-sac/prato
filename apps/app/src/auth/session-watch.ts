/**
 * Watches the `me` entry while a guarded tab is mounted (spec 011b, AC3). The cache must never
 * outlive the identity it was fetched for: a sign-out (other tab, expiry, revocation) or a
 * different user on the same device clears every other query before anything else renders.
 */
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { clearPendingInvite, sessionTokenStorage } from '../household/invite-token.ts';
import type { OfflineStore } from '../shopping/offline-store.ts';
import { endListSync } from '../shopping/sync.ts';
import { entrarRedirect } from './continuation.ts';
import { meKey, meQuery } from './session.ts';

/**
 * Drops every query except the exact `me` entry, which already holds the new identity (or `null`), and every
 * mutation, so no pending write of the previous identity is overlaid on the new one's screens.
 */
function clearOtherQueries(queryClient: QueryClient, offline: OfflineStore) {
  endListSync(queryClient);
  void offline.wipe();
  queryClient.removeQueries({
    // Only the exact `me` entry survives: per-person keys such as ['me', 'measurements'] share
    // its first segment and must go with the previous identity.
    predicate: (q) => !(q.queryKey.length === meKey.length && q.queryKey[0] === meKey[0]),
  });
  queryClient.getMutationCache().clear();
}

export function useSessionWatch() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { auth, offline } = router.options.context;
  const { data } = useQuery(meQuery(auth));
  const lastUserId = useRef<string | undefined>(undefined);
  // Bumped on every identity change; the layout keys its outlet on it so mounted screens (and
  // their component state) are rebuilt instead of keeping the previous identity's data.
  const [generation, setGeneration] = useState(0);

  useEffect(() => {
    if (data === undefined) return;
    if (data === null) {
      lastUserId.current = undefined;
      clearOtherQueries(queryClient, offline);
      setGeneration((g) => g + 1);
      // Read once: the pending location changes while this navigation runs.
      const { resolvedLocation, location } = router.state;
      const at = resolvedLocation ?? location;
      // Never the fragment: `next` is a path and a query only.
      void router.navigate(entrarRedirect(at.pathname + at.searchStr));
      return;
    }
    const previous = lastUserId.current;
    lastUserId.current = data.userId;
    if (previous !== undefined && previous !== data.userId) {
      clearOtherQueries(queryClient, offline);
      setGeneration((g) => g + 1);
      // A token captured for the previous identity must not be offered to the new one.
      clearPendingInvite(sessionTokenStorage());
      // Re-run the guard and loaders so the route context carries the new `me`.
      void router.invalidate();
    }
  }, [data, queryClient, router, offline]);
  return generation;
}
