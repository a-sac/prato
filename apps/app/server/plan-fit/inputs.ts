/**
 * Builds the plan-fit `observe` input (spec 025d) from the caller's own rows only: the active plan
 * version (022), the 025b estimate and the 025b1 training routine. Every read goes through
 * `sdb.own`; nothing here takes or returns a person id, and nothing logs a value.
 *
 * - `derivedComplete` is omitted until the server derives 025a targets from food composition: a
 *   `derived` daily target is then never compared (fail closed, 025c AC1).
 * - Training is the 025b1 routine (`source: 'routine'`); 039 adds the week override later.
 * - 051 (logged weeks) is not built yet, so `logged` is always empty.
 */
import {
  type BmrMethod,
  type EnergyMethod,
  type Estimate,
  type IsoDate,
  type LoggedWeek,
  type ObserveInput,
  type PlanFitEstimate,
  type PlanRulesVersion,
  type TrainingLoad,
} from '@prato/domain';
import { currentEstimate, type MeasurementTxDb, readProfile } from '../measurements/store.ts';
import { loadCurrent } from '../plan-rules/store.ts';

export type PlanFitTxDb = MeasurementTxDb;

const ENERGY: Readonly<Record<BmrMethod, EnergyMethod>> = {
  msj: 'mifflinStJeor',
  tenHaaf: 'tenHaafWeijs',
  cunningham: 'cunningham',
};

/** The 025b estimate in 025c's structural shape; a day without training reads the rest day. */
export function toPlanFitEstimate(e: Estimate): PlanFitEstimate {
  const day = (d: Estimate['daily']['rest']) => ({
    kcal: [d.kcal.min, d.kcal.max] as const,
    proteinG: [d.proteinG.min, d.proteinG.max] as const,
  });
  const first = e.bmr.methods[0];
  return {
    rest: day(e.daily.rest),
    training: day(e.daily.training ?? e.daily.rest),
    method: {
      energy: first ? ENERGY[first] : 'mifflinStJeor',
      activityFactor: [e.basis.pal[0], e.basis.pal[1]],
      proteinGPerKg: [e.basis.proteinGPerKg[0], e.basis.proteinGPerKg[1]],
    },
  };
}

/** The routine training load: days per week and the typical training day's minutes × days. */
export function routineTraining(
  profile: { trainingDaysPerWeek: number; trainingDay: readonly { minutes: number }[] } | null,
): TrainingLoad {
  if (!profile) return { daysPerWeek: 0, minutesPerWeek: 0, source: 'routine' };
  const perDay = profile.trainingDay.reduce((n, s) => n + s.minutes, 0);
  return {
    daysPerWeek: profile.trainingDaysPerWeek,
    minutesPerWeek: perDay * profile.trainingDaysPerWeek,
    source: 'routine',
  };
}

export interface PlanFitInputs {
  /** `null` without an active plan. */
  readonly observe: ObserveInput | null;
  /** Whether the person has an estimate now (without one, no row is ever created). */
  readonly hasEstimate: boolean;
  readonly logged: readonly LoggedWeek[];
}

/**
 * The caller's observation for `today`, from their own active plan, estimate and routine. `current`
 * is the caller's already-loaded `loadCurrent` list (MCP `context` has it), so it is not read twice.
 */
export async function planFitInputs(
  sdb: PlanFitTxDb,
  today: IsoDate,
  current?: readonly PlanRulesVersion[],
): Promise<PlanFitInputs> {
  current ??= await loadCurrent(sdb);
  const active = current.find((v) => v.status === 'active');
  if (!active) return { observe: null, hasEstimate: false, logged: [] };
  const [estimate, profile] = await Promise.all([
    currentEstimate(sdb, today),
    readProfile(sdb, today),
  ]);
  const est = estimate.status === 'ok' ? toPlanFitEstimate(estimate.estimate) : null;
  return {
    observe: {
      at: today,
      plan: {
        version: active.version,
        effectiveFrom: active.effectiveFrom,
        content: active.content,
      },
      estimate: est,
      training: routineTraining(profile),
    },
    hasEstimate: est !== null,
    logged: [],
  };
}
