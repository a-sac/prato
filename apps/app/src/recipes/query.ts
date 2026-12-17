/**
 * Recipes as Query entries (spec 026b). Keys start with `recipes`, not `me`, so the session watch
 * drops them on any identity change. Stale after 30 s and refetched on focus and reconnect: the
 * partner may edit (DR-47).
 */
import { queryOptions } from '@tanstack/react-query';
import type { RecipesApi } from './api.ts';
import type { RecipeBankApi } from './bank-api.ts';

export const recipesKey = ['recipes'] as const;

export function recipeListQuery(api: RecipesApi) {
  return queryOptions({
    queryKey: [...recipesKey, 'list'] as const,
    queryFn: () => api.list(),
    // Offline cold start: fail into the error state, never a paused skeleton.
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

export function recipeQuery(api: RecipesApi, id: string) {
  return queryOptions({
    queryKey: [...recipesKey, 'detail', id] as const,
    queryFn: () => api.get(id),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

export function bankListQuery(api: RecipeBankApi) {
  return queryOptions({
    queryKey: [...recipesKey, 'bank', 'list'] as const,
    queryFn: () => api.list(),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

export function bankQuery(api: RecipeBankApi, id: string) {
  return queryOptions({
    queryKey: [...recipesKey, 'bank', 'detail', id] as const,
    queryFn: () => api.get(id),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}
