/**
 * The caller's plan (active version and open draft) as one Query entry (spec 023). The key starts
 * with `me`, so the session watch drops it on any identity change.
 */
import { queryOptions } from '@tanstack/react-query';
import type { PlanApi } from './api.ts';

export const planKey = ['me', 'plan'] as const;

export function planQuery(api: PlanApi) {
  return queryOptions({
    queryKey: planKey,
    queryFn: () => api.get(),
    // Offline cold start: fail into the error state, never a paused skeleton.
    networkMode: 'always',
  });
}
