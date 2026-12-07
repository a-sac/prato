import { applyHouseholdOps, defaultHouseholdContext } from '@prato/domain';
import type { HouseholdContext, HouseholdOp } from '@prato/domain';
import { vi } from 'vitest';
import { parseHouseholdContextResponse } from '@/context/api';
import type { ContextApi, OpsResult, StoredContext } from '@/context/api';

export const MEMBER_A = 'm-a';
export const MEMBER_B = 'm-b';

/** Synthetic shared context for members `m-a` and `m-b`. */
export function syntheticContext(memberIds: readonly string[] = [MEMBER_A, MEMBER_B]) {
  return defaultHouseholdContext(memberIds);
}

/**
 * Fake `ContextApi` that runs the real domain `applyHouseholdOps` over an in-memory document, so
 * it cannot drift from 029b's rules. `week` is added to the body like the server does, to prove the
 * parser drops it.
 */
export function fakeContext(initial: HouseholdContext = syntheticContext()) {
  const state: StoredContext = { context: structuredClone(initial), rev: 0 };
  const household = vi.fn<ContextApi['household']>(() =>
    Promise.resolve(
      parseHouseholdContextResponse({
        context: structuredClone(state.context),
        rev: state.rev,
        week: { days: [], own: { viewerId: MEMBER_A, sick: [], freeMeals: [] } },
      }),
    ),
  );
  const householdOps = vi.fn<ContextApi['householdOps']>(
    (ops: HouseholdOp[]): Promise<OpsResult> => {
      const next = applyHouseholdOps(state.context, ops, {
        memberIds: Object.keys(state.context.pattern),
        newId: () => 'id-1',
      });
      if (!next.ok) {
        return Promise.resolve({
          ok: false,
          error: {
            status: 400,
            code: 'CONTEXT_INVALID',
            issues: (next.issues ?? []).map((i) => i.code),
          },
        });
      }
      state.context = next.value;
      state.rev += 1;
      return Promise.resolve({ ok: true, context: structuredClone(next.value), rev: state.rev });
    },
  );
  return { household, householdOps, state } satisfies ContextApi & { state: StoredContext };
}
