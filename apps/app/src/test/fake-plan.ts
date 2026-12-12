import { vi } from 'vitest';
import { applyPlanEdit, EMPTY_PLAN } from '@prato/domain';
import type { PlanRulesContent, Target } from '@prato/domain';
import { parsePlanState } from '@/plan/api';
import type { PlanApi, PlanState, PlanVersionView } from '@/plan/api';

export const dietitian = (min: number, max: number = min): Target => ({
  min,
  max,
  source: 'dietitian',
  reviewStatus: 'confirmedByDietitian',
});
export const estimate = (min: number, max: number): Target => ({
  min,
  max,
  source: 'estimated',
  reviewStatus: 'pending',
  method: 'claude-import',
});

/** Synthetic plan content (valid under `validatePlanRules`). */
export function syntheticContent(over: Partial<PlanRulesContent> = {}): PlanRulesContent {
  return {
    groups: [
      {
        id: 'proteina',
        name: 'Proteína',
        equivalents: [
          { food: 'Frango', grams: 100 },
          { food: 'Ovo', grams: 60, measure: '1 unidade' },
        ],
      },
      { id: 'cereais', name: 'Cereais', equivalents: [{ food: 'Aveia', grams: 40 }] },
    ],
    slots: [
      {
        kind: 'breakfast',
        dayTypes: ['rest', 'training'],
        exchanges: [{ groupId: 'cereais', portions: 2 }],
      },
      {
        kind: 'lunch',
        dayTypes: ['rest', 'training'],
        exchanges: [{ groupId: 'proteina', portions: 3 }],
        targets: { kcal: dietitian(500, 600) },
      },
    ],
    daily: { rest: { kcal: dietitian(1800, 2000), proteinG: dietitian(100) } },
    rules: [{ kind: 'note', id: 'r1', text: 'Beber água ao longo do dia' }],
    ...over,
  };
}

export function syntheticVersion(over: Partial<PlanVersionView> = {}): PlanVersionView {
  return {
    version: 1,
    rev: '2026-12-01T10:00:00.000Z',
    source: 'pdf',
    basedOn: null,
    effectiveFrom: null,
    activatedAt: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
    content: syntheticContent(),
    ...over,
  };
}

/**
 * Fake `PlanApi`; the state goes through the real parser, like the server's body would. A
 * successful activate or discard changes the state, so the refetch after it is realistic.
 */
export function fakePlan(initial: Partial<PlanState> = {}) {
  const state: PlanState = { today: '2026-12-05', active: null, draft: null, ...initial };
  const get = vi.fn<PlanApi['get']>(() => Promise.resolve(parsePlanState(structuredClone(state))));
  const edit = vi.fn<PlanApi['edit']>(({ expect, edit: e }) => {
    const draft = state.draft;
    if ((expect === null) !== (draft === null) || (draft && expect?.rev !== draft.rev))
      return Promise.resolve({ ok: false, failure: { kind: 'changed' } });
    const base = draft?.content ?? state.active?.content ?? EMPTY_PLAN;
    const r = applyPlanEdit(base, e);
    if (!r.ok)
      return Promise.resolve({
        ok: false,
        failure: { kind: 'rejected', issues: r.issues ? r.issues.map((i) => ({ ...i })) : [] },
      });
    const next = syntheticVersion({
      version: draft?.version ?? (state.active?.version ?? 0) + 1,
      rev: `2026-12-05T10:00:0${String(edit.mock.calls.length % 10)}.000Z`,
      source: draft?.source ?? 'manual',
      content: r.value,
    });
    state.draft = next;
    return Promise.resolve({ ok: true, draft: structuredClone(next) });
  });
  const activate = vi.fn<PlanApi['activate']>(({ effectiveFrom }) => {
    if (state.draft) {
      state.active = {
        ...state.draft,
        effectiveFrom,
        activatedAt: `${effectiveFrom}T09:00:00.000Z`,
      };
      state.draft = null;
    }
    return Promise.resolve({ ok: true });
  });
  const discard = vi.fn<PlanApi['discard']>(() => {
    state.draft = null;
    return Promise.resolve({ ok: true });
  });
  return { get, edit, activate, discard, state } satisfies PlanApi & { state: PlanState };
}
