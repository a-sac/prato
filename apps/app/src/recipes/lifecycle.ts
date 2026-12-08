/**
 * Remove and restore a recipe (spec 026d): mutations over `RecipesApi.archive` / `restore`.
 * On success the detail cache is patched and the list keys are invalidated; a 401 invalidates
 * `me`. The failure is returned to the caller, which maps it with `lifecycleFailure`.
 */
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { meKey } from '@/auth/session';
import type { RecipeSaveError, RecipesApi } from './api.ts';
import { recipeQuery, recipesKey } from './query.ts';

export type LifecycleResult = { ok: true } | { ok: false; error: RecipeSaveError };

function useLifecycle(
  api: RecipesApi,
  id: string,
  archived: boolean,
  run: () => Promise<LifecycleResult>,
) {
  const queryClient = useQueryClient();
  return useMutation<LifecycleResult>({
    // The caller guards with `useOnline`; a paused mutation would look like a hang.
    networkMode: 'always',
    mutationFn: async () => {
      try {
        return await run();
      } catch {
        return { ok: false, error: 'network' };
      }
    },
    onSuccess: (res) => {
      if (res.ok) {
        queryClient.setQueryData(recipeQuery(api, id).queryKey, (d) =>
          d ? { ...d, archived } : d,
        );
        void queryClient.invalidateQueries({ queryKey: recipesKey });
      } else if (res.error !== 'network' && res.error.status === 401) {
        void queryClient.invalidateQueries({ queryKey: meKey });
      } else if (res.error !== 'network' && res.error.status === 404) {
        void queryClient.invalidateQueries({ queryKey: recipesKey });
      }
    },
  });
}

export const useArchiveRecipe = (api: RecipesApi, id: string) =>
  useLifecycle(api, id, true, () => api.archive(id));

export const useRestoreRecipe = (api: RecipesApi, id: string) =>
  useLifecycle(api, id, false, () => api.restore(id));
