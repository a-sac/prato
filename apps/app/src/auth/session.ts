/**
 * The session as one TanStack Query entry (spec 011b). It is the only session cache on the client
 * (no Better Auth `useSession`). 012 extends `Me` with `household`.
 */
import { queryOptions } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { NetworkError, pickMe } from './api.ts';
import type { AuthApi, Me } from './api.ts';

export const meKey = ['me'] as const;

/** The signed-in user id as cached now (`undefined` when signed out or not loaded yet). */
export function currentUserId(queryClient: QueryClient): string | undefined {
  return queryClient.getQueryData<Me | null>(meKey)?.userId;
}

const MAX_NETWORK_RETRIES = 2;

export function meQuery(auth: AuthApi) {
  return queryOptions({
    queryKey: meKey,
    queryFn: async () => pickMe(await auth.getMe()),
    staleTime: 5 * 60_000,
    retry: (failures: number, error: unknown) =>
      error instanceof NetworkError && failures < MAX_NETWORK_RETRIES,
    // 'always': a focus refetches even when fresh, so a sign-out in another tab or a revoked
    // session shows up when the app comes back (`true` would wait for the 5 min staleTime).
    refetchOnWindowFocus: 'always',
    // Offline cold start: fail into the error state instead of pausing in the pending one.
    networkMode: 'always',
  });
}
