/**
 * The caller's own food preferences as one Query entry plus their write path (spec 028, the 029c
 * model). Writes are serialised (one in flight, a mutation `scope`) and every control shows the
 * cached server document with the pending ops applied by the domain's `applyFoodPrefsOps`: no
 * client-side copy of the rules. The key is not `me`, so the session watch drops it on any
 * identity change.
 */
import { applyFoodPrefsOps } from '@prato/domain';
import type { FoodPrefs, FoodPrefsOp, ValidFoodPrefs } from '@prato/domain';
import {
  onlineManager,
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { currentUserId, meKey } from '@/auth/session';
import type { PrefsApi, PrefsOpsResult, StoredPrefs } from './api';
import { PREFS_OFFLINE, prefsWriteFailure, type PrefsFailure } from './errors';

export const prefsKey = ['prefs', 'own'] as const;
const WRITE_KEY = ['prefs', 'own', 'write'] as const;
const WRITE_SCOPE = { id: 'food-prefs' } as const;

export function prefsQuery(api: PrefsApi) {
  return queryOptions({
    queryKey: prefsKey,
    queryFn: () => api.get(),
    // Offline cold start: fail into the error state, never a paused skeleton.
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

/** One status and one danger region per section. 028c adds its sections here. */
export type PrefsSection = 'avoid' | 'slots';

interface WriteVars {
  ops: FoodPrefsOp[];
  section: PrefsSection;
  userId: string | undefined;
}

export type PrefsNotice =
  { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | ({ kind: 'failed' } & PrefsFailure);

/**
 * The client never knows the food catalog; the server checks `unknownFood`. Overlay and local
 * checks only shape the display.
 */
const ANY_FOOD = { isFood: () => true };

export function overlayPrefs(
  base: ValidFoodPrefs,
  pending: readonly (readonly FoodPrefsOp[])[],
): FoodPrefs {
  let doc: ValidFoodPrefs = base;
  for (const ops of pending) {
    const next = applyFoodPrefsOps(doc, ops, ANY_FOOD);
    if (next.ok) doc = next.value;
  }
  return doc;
}

/**
 * The displayed document and the section's write function. `write` returns after queueing; the
 * outcome lands in `notice` (a persistent live region in the section).
 */
export function usePrefsWrite(section: PrefsSection, stored: StoredPrefs) {
  const { prefs: api } = useRouter().options.context;
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<PrefsNotice>({ kind: 'idle' });
  // Stored weeks are not rewritten on a change: once one lands, the section says so (`replan`).
  const [changed, setChanged] = useState(false);

  const pendingVars = useMutationState({
    filters: { mutationKey: WRITE_KEY, status: 'pending' },
    select: (m) => m.state.variables as WriteVars,
  });
  const prefs = useMemo(
    () =>
      overlayPrefs(
        stored.prefs,
        pendingVars.map((v) => v.ops),
      ),
    [stored.prefs, pendingVars],
  );
  const saving = pendingVars.some((v) => v.section === section);

  const mutation = useMutation<PrefsOpsResult, Error, WriteVars>({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    networkMode: 'always',
    mutationFn: ({ ops }) => api.ops(ops),
    onSuccess: (result, vars) => {
      if (vars.userId === undefined || currentUserId(queryClient) !== vars.userId) return;
      if (result.ok) {
        queryClient.setQueryData<StoredPrefs>(prefsKey, (prev) =>
          prev ? { ...prev, prefs: result.prefs, rev: result.rev } : prev,
        );
        setChanged(true);
        // A failure stays visible until the next write is queued.
        setNotice((prev) => (prev.kind === 'failed' ? prev : { kind: 'saved' }));
        return;
      }
      const { error } = result;
      if (error !== 'network' && error.status === 401) {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
      // Anything but a 400 or 401 may have been applied (or the doc moved on): converge.
      if (error === 'network' || (error.status !== 400 && error.status !== 401)) {
        void queryClient.invalidateQueries({ queryKey: prefsKey });
      }
      setNotice({ kind: 'failed', ...prefsWriteFailure(error) });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: prefsKey });
      setNotice({ kind: 'failed', ...prefsWriteFailure('network') });
    },
  });

  /** `false` when refused locally (offline or invalid); nothing is sent then. */
  function write(ops: FoodPrefsOp[]): boolean {
    if (!onlineManager.isOnline()) {
      setNotice({ kind: 'failed', ...PREFS_OFFLINE });
      return false;
    }
    if (!applyFoodPrefsOps(prefs, ops, ANY_FOOD).ok) {
      setNotice({ kind: 'failed', tone: 'danger', key: 'screens.prefs.status.failed' });
      return false;
    }
    setNotice({ kind: 'idle' });
    mutation.mutate({ ops, section, userId: currentUserId(queryClient) });
    return true;
  }

  const shown: PrefsNotice =
    notice.kind === 'failed' ? notice : saving ? { kind: 'saving' } : notice;
  return { prefs, write, notice: shown, changed };
}
