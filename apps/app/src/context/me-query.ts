/**
 * The caller's private context (spec 029g) as one Query entry plus its write path. The key carries
 * the user id, so an entry is only ever read back by the identity it was fetched for, even when the
 * identity changed while no session watch was mounted (ADR-072); it starts with `context`, not
 * `me`, so the session watch also drops it, and it is not a prefix of the household key, so
 * household refetches never touch it. Writes are serialised like
 * the household ones (their own mutation `scope`); pending removals and re-puts are overlaid with
 * the domain's `applyPersonOps`. A create without an id is not overlaid: the server mints the id.
 * Every write is bound to the identity that started it: the mutation key carries the user id (no
 * other identity's pending ops are overlaid) and a response that lands after an identity change is
 * dropped instead of written into the new identity's cache.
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
import { currentUserId, meKey } from '@/auth/session';
import type { ContextApi, PersonContextAndRev, PersonOpsResult } from './api';
import { OFFLINE_FAILURE, writeFailure } from './errors';
import type { WriteNotice } from './query';

export const personContextKey = (userId: string | undefined) =>
  ['context', 'me', userId ?? null] as const;
const writeKey = (userId: string | undefined) => ['context', 'me', userId ?? null, 'write'];
const WRITE_SCOPE = { id: 'person-context' } as const;

export function personContextQuery(api: ContextApi, userId: string | undefined) {
  return queryOptions({
    queryKey: personContextKey(userId),
    enabled: userId !== undefined,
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

interface WriteVars {
  ops: PersonOp[];
  /** The identity that started the write. */
  userId: string | undefined;
}

export function usePersonContextWrite(stored: PersonContextAndRev) {
  const { context: api } = useRouter().options.context;
  const queryClient = useQueryClient();
  const [outcome, setOutcome] = useState<WriteNotice>({ kind: 'idle' });
  const userId = currentUserId(queryClient);
  const mutationKey = writeKey(userId);

  const pending = useMutationState({
    filters: { mutationKey, status: 'pending' },
    select: (m) => (m.state.variables as WriteVars).ops,
  });
  const context = useMemo(() => personOverlay(stored.context, pending), [stored.context, pending]);
  const saving = pending.length > 0;

  const mutation = useMutation<PersonOpsResult, Error, WriteVars>({
    mutationKey,
    scope: WRITE_SCOPE,
    networkMode: 'always',
    mutationFn: ({ ops }) => api.meOps(ops),
    onSuccess: (result, vars) => {
      // Another identity (or none) now owns the cache: never write this response into it.
      if (vars.userId === undefined || currentUserId(queryClient) !== vars.userId) return;
      if (result.ok) {
        queryClient.setQueryData<PersonContextAndRev>(personContextKey(vars.userId), {
          context: result.context,
          rev: result.rev,
        });
        setOutcome((prev) => (prev.kind === 'failed' ? prev : { kind: 'saved' }));
        if (queryClient.isMutating({ mutationKey: writeKey(vars.userId) }) <= 1) {
          void queryClient.invalidateQueries({
            queryKey: personContextKey(vars.userId),
            exact: true,
          });
        }
        return;
      }
      const { error } = result;
      if (error !== 'network' && error.status === 401) {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
      if (error === 'network' || (error.status !== 400 && error.status !== 401)) {
        void queryClient.invalidateQueries({
          queryKey: personContextKey(vars.userId),
          exact: true,
        });
      }
      setOutcome({ kind: 'failed', ...writeFailure(error) });
    },
    onError: (_error, vars) => {
      void queryClient.invalidateQueries({ queryKey: personContextKey(vars.userId), exact: true });
      setOutcome({ kind: 'failed', ...writeFailure('network') });
    },
  });

  /**
   * Resolves `true` when the server accepted and the identity is still the one that started the
   * write; `false` when refused locally (offline), failed, or the identity changed. The promise
   * settles even after the caller unmounts, so a follow-up can run to completion.
   */
  function save(ops: PersonOp[]): Promise<boolean> {
    if (!onlineManager.isOnline()) {
      setOutcome({ kind: 'failed', ...OFFLINE_FAILURE });
      return Promise.resolve(false);
    }
    setOutcome({ kind: 'idle' });
    return mutation.mutateAsync({ ops, userId }).then(
      (result) => result.ok && userId !== undefined && currentUserId(queryClient) === userId,
      () => false,
    );
  }

  const notice: WriteNotice =
    outcome.kind === 'failed' ? outcome : saving ? { kind: 'saving' } : outcome;
  return { context, save, notice, saving };
}
