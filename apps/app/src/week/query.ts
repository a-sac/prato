/**
 * The week as a Query entry (spec 033c). Keys start with `week`, not `me`, so the session watch
 * drops them on any identity change. Polled every 10 s while the tab is visible (ADR-007) so the
 * other member's approval shows up.
 */
import { queryOptions } from '@tanstack/react-query';
import type { WeekApi } from './api.ts';

export const weekKey = ['week'] as const;
export const WEEK_POLL_MS = 10_000;

export function weekQuery(api: WeekApi, start: string) {
  return queryOptions({
    queryKey: [...weekKey, start] as const,
    queryFn: () => api.get(start),
    networkMode: 'always',
    staleTime: 5_000,
    refetchInterval: WEEK_POLL_MS,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
