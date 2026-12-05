/**
 * The caller's Claude connections as one Query entry (spec 014). The key is not `me`, so the
 * session watch drops it on any identity change.
 */
import { queryOptions } from '@tanstack/react-query';
import type { ClaudeApi } from './api.ts';

export const connectionsKey = ['claude', 'connections'] as const;

export function connectionsQuery(api: ClaudeApi) {
  return queryOptions({
    queryKey: connectionsKey,
    queryFn: () => api.list(),
    // Offline cold start: fail into the error state, never a paused skeleton.
    networkMode: 'always',
  });
}
