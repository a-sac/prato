/**
 * The caller's plan targets next to their derived ones (spec 025b2 targets card; 025a). Reads only
 * the caller's own active plan through `own` (plan rows are `self`, ADR-074) and computes derived
 * targets on read (ADR-042); nothing is stored and nothing is written to the plan. The estimate
 * column comes from `GET /api/me/estimates`. Numbers, sources and review status only: no plan text.
 */
import {
  dailyTargetsFor,
  type DayType,
  deriveTargets,
  type Food,
  type PlanRulesContent,
  type Target,
  type TargetPair,
  targetsSideBySide,
} from '@prato/domain';
import { loadCurrent, type PlanTxDb } from '../plan-rules/store.ts';

export interface TargetPairView {
  plan: Target | null;
  derived: Target | null;
  derivedPartial: boolean;
}
export interface DayTargetsView {
  kcal: TargetPairView;
  proteinG: TargetPairView;
}
export type PlanTargetsView =
  { plan: false } | { plan: true; days: { rest: DayTargetsView; training?: DayTargetsView } };

const pairView = (p: TargetPair): TargetPairView => ({
  plan: p.plan ?? null,
  derived: p.derived ?? null,
  derivedPartial: p.derived !== undefined && p.derivedPartial === true,
});

export function planTargets(content: PlanRulesContent, foods: readonly Food[]): PlanTargetsView {
  const derived = deriveTargets(content, foods);
  const day = (d: DayType): DayTargetsView => {
    // Fail closed: an invalid plan or food shows the plan's own values only, never derived ones.
    const s: Partial<Record<'kcal' | 'proteinG', TargetPair>> = derived.ok
      ? targetsSideBySide(content, derived.value, d).daily
      : Object.fromEntries(
          Object.entries(dailyTargetsFor(content, d)).map(([k, plan]) => [k, { plan }]),
        );
    return { kcal: pairView(s.kcal ?? {}), proteinG: pairView(s.proteinG ?? {}) };
  };
  const training =
    content.daily.training !== undefined || (derived.ok && !derived.value.days.training.fallback);
  return {
    plan: true,
    days: { rest: day('rest'), ...(training ? { training: day('training') } : {}) },
  };
}

/** The caller's active plan's targets, or `{ plan: false }` when there is none. */
export async function currentPlanTargets(
  sdb: PlanTxDb,
  foods: () => readonly Food[],
): Promise<PlanTargetsView> {
  const active = (await loadCurrent(sdb)).find((v) => v.status === 'active');
  return active ? planTargets(active.content, foods()) : { plan: false };
}
