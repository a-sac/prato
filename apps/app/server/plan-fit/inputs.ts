/**
 * Builds the plan-fit `observe` input (spec 025d) from the caller's own rows only: the active plan
 * version (022), the 025b estimate and the 025b1 training routine. Every read goes through
 * `sdb.own`; nothing here takes or returns a person id, and nothing logs a value.
 *
 * - `derivedComplete` comes from 025a's `partial` flags, derived on read from the committed food
 *   catalog: a stored `derived` daily target counts only when today's derivation for its block is
 *   complete and gives the same stored range; anything else leaves the flag `false` (fail closed,
 *   ADR-099).
 * - Training is the 025b1 routine (`source: 'routine'`); 039 adds the week override later.
 * - 051 (logged weeks) is not built yet, so `logged` is always empty.
 */
import {
  type BmrMethod,
  type DayType,
  type DerivedCompleteness,
  deriveTargets,
  type EnergyMethod,
  type Estimate,
  type Food,
  type IsoDate,
  type LoggedWeek,
  type ObserveInput,
  type PlanFitEstimate,
  type PlanRulesContent,
  type PlanRulesVersion,
  type TrainingLoad,
  toDerivedTarget,
} from '@prato/domain';
import { nutritionFoods } from '../foods/catalog.ts';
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

const MACROS = ['kcal', 'proteinG'] as const;

/**
 * Per stored daily block (`rest`, and `training` only when the plan stores it) and macro: `true`
 * only when the stored target is `derived`, the 025a derivation of that block succeeds with a
 * non-partial value (a `training` block needs its own training slots, not the rest fallback) and
 * that value rounds to the stored range. Without a stored `training` block, training days read
 * `rest`, so `rest` is also `false` unless the plan's training derivation falls back to rest or
 * rounds to the same range. Any doubt is `false`, so the target is not compared.
 */
export function derivedCompleteFor(
  content: PlanRulesContent,
  foods: readonly Food[],
): DerivedCompleteness {
  const derived = deriveTargets(content, foods);
  const days = derived.ok ? derived.value.days : null;
  const matches = (dt: DayType, m: (typeof MACROS)[number]) => {
    const t = content.daily[dt]?.[m];
    const day = days?.[dt];
    const v = day?.fallback === false ? day.daily[m] : null;
    if (t?.source !== 'derived' || !v || v.partial) return false;
    const d = toDerivedTarget(v, m);
    return d.min === t.min && d.max === t.max;
  };
  const block = (dt: DayType) => Object.fromEntries(MACROS.map((m) => [m, matches(dt, m)]));
  if (content.daily.training) return { rest: block('rest'), training: block('training') };
  // Training days read the stored rest block, so it vouches for them only when the plan has no
  // training slots of its own or their derivation rounds to the same stored rest range.
  const restCoversTraining = (m: (typeof MACROS)[number]) => {
    if (days?.training.fallback) return true;
    const t = content.daily.rest[m];
    const v = days?.training.daily[m];
    if (!t || !v || v.partial) return false;
    const d = toDerivedTarget(v, m);
    return d.min === t.min && d.max === t.max;
  };
  return {
    rest: Object.fromEntries(MACROS.map((m) => [m, matches('rest', m) && restCoversTraining(m)])),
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
  foods: () => readonly Food[] = nutritionFoods,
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
        derivedComplete: derivedCompleteFor(active.content, foods()),
      },
      estimate: est,
      training: routineTraining(profile),
    },
    hasEstimate: est !== null,
    logged: [],
  };
}
