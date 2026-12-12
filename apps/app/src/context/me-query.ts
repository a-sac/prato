/**
 * The caller's private context (spec 029g) as one Query entry plus its write path. The key starts
 * with `context`, not `me`, so the session watch drops it on any identity change, and it is not a
 * prefix of the household key, so household refetches never touch it. Writes are serialised like
 * the household ones (their own mutation `scope`); pending removals and re-puts are overlaid with
 * the domain's `applyPersonOps`. A create without an id is not overlaid: the server mints the id.
 */
import { applyPersonOps } from '@prato/domain';
import type { PersonContext, PersonOp } from '@prato/domain';
import {
  onlineManager,
  queryOptions,
  useMutation,
  useMutationState,
  useQueryClient,
} from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useMemo, useState } from 'react';
import { meKey } from '@/auth/session';
import type { ContextApi, PersonContextAndRev, PersonOpsResult } from './api';
import { OFFLINE_FAILURE, writeFailure } from './errors';
import type { WriteNotice } from './query';

export const personContextKey = ['context', 'me'] as const;
const WRITE_KEY = ['context', 'me', 'write'] as const;
const WRITE_SCOPE = { id: 'person-context' } as const;

export function personContextQuery(api: ContextApi) {
  return queryOptions({
    queryKey: personContextKey,
    queryFn: () => api.me(),
    networkMode: 'always',
    staleTime: 30_000,
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
}

const noId = (): string => {
  throw new Error('overlaid ops carry their id');
};

const hasId = (op: PersonOp): boolean => op.op !== 'putPrivateMode' || op.mode.id !== undefined;

/** The cached document with the pending ops applied; id-less creates wait for the server. */
export function personOverlay(
  base: PersonContext,
  pending: readonly (readonly PersonOp[])[],
): PersonContext {
  let doc = base;
  for (const ops of pending) {
    const next = applyPersonOps(doc, ops.filter(hasId), { newId: noId });
    if (next.ok) doc = next.value;
  }
  return doc;
}

export function usePersonContextWrite(stored: PersonContextAndRev) {
  const { context: api } = useRouter().options.context;
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<WriteNotice>({ kind: 'idle' });

  const pending = useMutationState({
    filters: { mutationKey: WRITE_KEY, status: 'pending' },
    select: (m) => m.state.variables as PersonOp[],
  });
  const context = useMemo(() => personOverlay(stored.context, pending), [stored.context, pending]);
  const saving = pending.length > 0;

  const mutation = useMutation<PersonOpsResult, Error, PersonOp[]>({
    mutationKey: WRITE_KEY,
    scope: WRITE_SCOPE,
    networkMode: 'always',
    mutationFn: (ops) => api.meOps(ops),
    onSuccess: (result) => {
      if (result.ok) {
        queryClient.setQueryData<PersonContextAndRev>(personContextKey, {
          context: result.context,
          rev: result.rev,
        });
        setOutcome((prev) => (prev.kind === 'failed' ? prev : { kind: 'saved' }));
        if (queryClient.isMutating({ mutationKey: WRITE_KEY }) <= 1) {
          void queryClient.invalidateQueries({ queryKey: personContextKey, exact: true });
        }
        return;
      }
      const { error } = result;
      if (error !== 'network' && error.status === 401) {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
      if (error === 'network' || (error.status !== 400 && error.status !== 401)) {
        void queryClient.invalidateQueries({ queryKey: personContextKey, exact: true });
      }
      setOutcome({ kind: 'failed', ...writeFailure(error) });
    },
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: personContextKey, exact: true });
      setOutcome({ kind: 'failed', ...writeFailure('network') });
    },
  });

  /** `false` when refused locally (offline); `onSaved` runs when the server accepted. */
  function write(ops: PersonOp[], opts?: { onSaved?: () => void }): boolean {
    if (!onlineManager.isOnline()) {
      setOutcome({ kind: 'failed', ...OFFLINE_FAILURE });
      return false;
    }
    setOutcome({ kind: 'idle' });
    mutation.mutate(ops, {
      onSuccess: (result) => {
        if (result.ok) opts?.onSaved?.();
      },
    });
    return true;
  }

  const notice: WriteNotice =
    outcome.kind === 'failed' ? outcome : saving ? { kind: 'saving' } : outcome;
  return { context, write, notice, saving };
}
