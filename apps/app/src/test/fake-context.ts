import { applyHouseholdOps, defaultHouseholdContext } from '@prato/domain';
import type { HouseholdContext, HouseholdOp } from '@prato/domain';
import { vi } from 'vitest';
import { addDays } from '@prato/domain';
import { parseHouseholdContextGet } from '@/context/api';
import type { ContextApi, ContextAndRev, OpsResult } from '@/context/api';

export const MEMBER_A = 'm-a';
export const MEMBER_B = 'm-b';
/** A synthetic Monday: the fake server's week start. */
export const WEEK_START = '2025-12-08';
/** Planted in `week.own`: it must never reach the cache or the DOM (029e privacy). */
export const OWN_MARKER = 'marker-private-id';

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
  const state: ContextAndRev = { context: structuredClone(initial), rev: 0 };
  const household = vi.fn<ContextApi['household']>(() =>
    Promise.resolve(
      parseHouseholdContextGet({
        context: structuredClone(state.context),
        rev: state.rev,
        week: {
          days: Array.from({ length: 7 }, (_, i) => ({ date: addDays(WEEK_START, i), meals: {} })),
          own: { viewerId: MEMBER_A, sick: [OWN_MARKER], freeMeals: [] },
        },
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
  return { household, householdOps, state } satisfies ContextApi & { state: ContextAndRev };
}
