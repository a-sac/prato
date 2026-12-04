/**
 * `GET /api/household` as one Query entry (spec 012e AC9). The parser is strict, so the cache only
 * ever holds names, roles and sharing prefs (and, for the owner, the invitee's email). The invite
 * link itself never enters the cache: it lives only in `InvitePanel`'s state.
 */
import { queryOptions } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import type { HouseholdApi, HouseholdView } from './api.ts';

export const householdKey = ['household'] as const;

export function householdQuery(api: HouseholdApi) {
  return queryOptions({
    queryKey: householdKey,
    queryFn: () => api.get(),
    // Offline cold start: fail into the error state, never a paused skeleton (AC9).
    networkMode: 'always',
  });
}

/** Patch the cached view (no-op when nothing is cached). */
export function updateHousehold(
  queryClient: QueryClient,
  patch: (view: HouseholdView) => HouseholdView,
): void {
  queryClient.setQueryData<HouseholdView>(householdKey, (v) => (v ? patch(v) : v));
}
