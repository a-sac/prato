/**
 * The household context as one Query entry plus its write path (spec 029c). The key starts with
 * `context`, not `me`, so the session watch drops it on any identity change. Writes are
 * serialised (one in flight, a mutation `scope`) and every control shows the cached server
 * document with the pending ops applied by the domain's `applyHouseholdOps`: no client-side copy
 * of the rules.
 */
import { applyHouseholdOps } from '@prato/domain';
import type { HouseholdContext, HouseholdOp } from '@prato/domain';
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
import type { NoticeTone } from '@/components/notice';
import type { MessageKey } from '@/i18n';
import type { ContextApi, OpsResult, StoredContext } from './api';
import { ISSUE_MESSAGE, OFFLINE_FAILURE, writeFailure } from './errors';

export const contextKey = ['context', 'household'] as const;
const WRITE_KEY = ['context', 'household', 'write'] as const;
const WRITE_SCOPE = { id: 'household-context' } as const;

export function householdContextQuery(api: ContextApi) {
  return queryOptions({
    queryKey: contextKey,
    queryFn: () => api.household(),
    // Offline cold start: fail into the error state, never a paused skeleton.
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

export type Section =
  | 'week'
  | 'shopping'
  | 'sick'
  | 'equipment'
  | 'rhythm'
  | 'novelty'
  | 'cooking'
  | 'pattern'
  | 'away'
  | 'events';

interface WriteVars {
  ops: HouseholdOp[];
  section: Section;
  /** The identity that started the write; a response landing after a change is dropped. */
  userId: string | undefined;
}

export type WriteNotice =
  | { kind: 'idle' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'failed'; tone: NoticeTone; key: MessageKey };

/** `set` ops never mint ids; the overlay must never be asked to. */
const noId = (): string => {
  throw new Error('set ops do not mint ids');
};

export function overlay(
  base: HouseholdContext,
  pending: readonly (readonly HouseholdOp[])[],
): HouseholdContext {
  let doc = base;
  const memberIds = Object.keys(base.pattern);
  for (const ops of pending) {
    const next = applyHouseholdOps(doc, ops, { memberIds, newId: noId });
    if (next.ok) doc = next.value;
  }
  return doc;
}

/**
 * The displayed document and the section's write function. `write` returns after queueing; the
 * outcome lands in `notice` (a persistent live region in the section).
 */
export function useHouseholdContextWrite(section: Section, stored: StoredContext) {
  const { context: api } = useRouter().options.context;
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<WriteNotice>({ kind: 'idle' });

  const pendingVars = useMutationState({
    filters: { mutationKey: WRITE_KEY, status: 'pending' },
    select: (m) => m.state.variables as WriteVars,
  });
  const context = useMemo(
    () =>
      overlay(
        stored.context,
        pendingVars.map((v) => v.ops),
      ),
    [stored.context, pendingVars],
  );
  const saving = pendingVars.some((v) => v.section === section);

  const mutation = useMutation<OpsResult, Error, WriteVars>({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    networkMode: 'always',
    mutationFn: ({ ops }) => api.householdOps(ops),
    onSuccess: (result, vars) => {
      if (vars.userId === undefined || currentUserId(queryClient) !== vars.userId) return;
      if (result.ok) {
        // Keep the cached week start: a write response does not carry it.
        queryClient.setQueryData<StoredContext>(contextKey, (prev) =>
          prev ? { ...prev, context: result.context, rev: result.rev } : prev,
        );
        // A failure stays visible until the next user-initiated write is queued.
        setOutcome((prev) => (prev.kind === 'failed' ? prev : { kind: 'saved' }));
        // Our own mutation still counts as pending here.
        if (queryClient.isMutating({ mutationKey: WRITE_KEY }) <= 1) {
          void queryClient.invalidateQueries({ queryKey: contextKey });
        }
        return;
      }
      const { error } = result;
      if (error !== 'network' && error.status === 401) {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
      // The server may have applied the op (lost response, 5xx after commit, malformed 200):
      // converge on its value. Only a 400 (rejected) or 401 (signed out) cannot have changed it.
      if (error === 'network' || (error.status !== 400 && error.status !== 401)) {
        void queryClient.invalidateQueries({ queryKey: contextKey });
      }
      setOutcome({ kind: 'failed', ...writeFailure(error) });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: contextKey });
      setOutcome({ kind: 'failed', ...writeFailure('network') });
    },
  });

  /**
   * `false` when refused locally (offline or invalid); `onSaved` runs when the server accepted,
   * `onFailed` when it did not (or the request failed).
   */
  function write(
    ops: HouseholdOp[],
    opts?: { onSaved?: () => void; onFailed?: () => void },
  ): boolean {
    if (refused(ops)) return false;
    mutation.mutate(
      { ops, section, userId: currentUserId(queryClient) },
      {
        onSuccess: (result) => {
          if (result.ok) opts?.onSaved?.();
          else opts?.onFailed?.();
        },
        onError: () => {
          opts?.onFailed?.();
        },
      },
    );
    return true;
  }

  /**
   * Like `write`, but the outcome is a promise that settles even after the caller unmounts:
   * `true` when the server accepted and the identity did not change meanwhile.
   */
  function save(ops: HouseholdOp[]): Promise<boolean> {
    if (refused(ops)) return Promise.resolve(false);
    const userId = currentUserId(queryClient);
    return mutation.mutateAsync({ ops, section, userId }).then(
      (result) => result.ok && userId !== undefined && currentUserId(queryClient) === userId,
      () => false,
    );
  }

  /** Offline or invalid: sets the notice and nothing is sent. Otherwise clears it. */
  function refused(ops: HouseholdOp[]): boolean {
    if (!onlineManager.isOnline()) {
      setOutcome({ kind: 'failed', ...OFFLINE_FAILURE });
      return true;
    }
    // Validate locally against what the user sees; nothing is sent when it cannot apply.
    const trial = applyHouseholdOps(context, ops, {
      memberIds: Object.keys(context.pattern),
      newId: noId,
    });
    if (!trial.ok) {
      const first = trial.issues?.[0]?.code;
      setOutcome({
        kind: 'failed',
        tone: 'danger',
        key: first ? ISSUE_MESSAGE[first] : writeFailure('network').key,
      });
      return true;
    }
    setOutcome({ kind: 'idle' });
    return false;
  }

  // A stored failure wins over "saving" so a later write never hides it.
  const notice: WriteNotice =
    outcome.kind === 'failed' ? outcome : saving ? { kind: 'saving' } : outcome;
  return { context, write, save, notice, saving };
}
