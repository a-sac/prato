import { addDays, weekStart, type IsoDate } from '../dates';
import { DAY_TYPES, SLOT_ORDER, type DayType } from '../plan-rules/types';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import { activeOn, classifyWeek, loggedIndex, usable } from './evaluate';
import { energyGap, proteinGap } from './observe';
import type {
  LoggedWeek,
  Observation,
  PlanFitStatus,
  PlanFitSummary,
  QuestionCode,
  SummaryDayType,
  SummarySignal,
  Timeline,
  TrendPoint,
} from './types';

/** A ratio as a percentage floored to a multiple of 5 (never overstated), never below 0. */
export function floorPct(ratio: number): number {
  return Math.max(0, Math.floor((ratio * 100 + 1e-6) / 5) * 5);
}

const pctOrNull = (g: number | null): number | null => (g === null ? null : floorPct(g));

function dayType(o: Observation, dt: DayType): SummaryDayType {
  const e = o.estimate?.[dt];
  return {
    planKcal: o.plan[dt].kcal,
    estKcal: e ? [e.kcal[0], e.kcal[1]] : null,
    planProteinG: o.plan[dt].proteinG,
    estProteinG: e ? [e.proteinG[0], e.proteinG[1]] : null,
  };
}

function trend(obs: readonly Observation[], today: IsoDate): TrendPoint[] {
  const out: TrendPoint[] = [];
  const thisWeek = weekStart(today);
  for (let i = B.trendWeeks - 1; i >= 0; i--) {
    const w = addDays(thisWeek, -7 * i);
    const end = addDays(w, 6);
    const o = activeOn(obs, end < today ? end : today);
    if (!o) continue;
    out.push({
      weekStart: w,
      trainingDays: o.training.daysPerWeek,
      trainingMin: o.training.minutesPerWeek,
      energyGapPct: pctOrNull(energyGap(o)),
      proteinGapPct: pctOrNull(proteinGap(o)),
    });
  }
  return out;
}

export interface SummaryInput {
  readonly status: PlanFitStatus;
  readonly timeline: Timeline;
  readonly logged: readonly LoggedWeek[];
  readonly today: IsoDate;
}

/**
 * The neutral summary to share with the dietitian. It only repeats plan values and estimate
 * bounds from the timeline: it never computes or proposes a target. `null` without an observation.
 */
export function planFitSummary({
  status,
  timeline,
  logged,
  today,
}: SummaryInput): PlanFitSummary | null {
  const obs = usable(timeline, today);
  const o = activeOn(obs, today);
  if (!o) return null;
  const byKey = loggedIndex(logged);
  const lastWeek = addDays(weekStart(today), -7);

  const signals: SummarySignal[] = [];
  const slotSignals: (SummarySignal & { kind: 'slotOftenSkipped' })[] = [];
  for (const k of status.kinds) {
    if (k.kind === 'energyBelowEstimate' || k.kind === 'proteinBelowEstimate') {
      const g = k.kind === 'energyBelowEstimate' ? energyGap(o) : proteinGap(o);
      signals.push({ kind: k.kind, since: k.since, gapPct: pctOrNull(g) ?? 0 });
    } else if (k.slot) {
      let weeks = 0;
      let skipped = 0;
      let count = 0;
      for (let w = addDays(k.since, -7 * (B.slotWeeks - 1)); w <= lastWeek; w = addDays(w, 7)) {
        const e = byKey.get(`${w}|${k.slot}`);
        if (!e || classifyWeek(e) === 'unknown') continue;
        weeks++;
        skipped += e.skipped;
        count += e.logged;
      }
      slotSignals.push({
        kind: 'slotOftenSkipped',
        slot: k.slot,
        skippedPct: count > 0 ? floorPct(skipped / count) : 0,
        weeks,
      });
    }
  }
  slotSignals.sort(
    (a, b) =>
      b.skippedPct - a.skippedPct || SLOT_ORDER.indexOf(a.slot) - SLOT_ORDER.indexOf(b.slot),
  );
  signals.push(...slotSignals.slice(0, B.summarySlotsMax));

  const raised = new Set(status.kinds.map((k) => k.kind));
  const questions: QuestionCode[] = [];
  if (raised.has('energyBelowEstimate'))
    questions.push('trainingLoadAccounted', 'energyForTraining');
  if (raised.has('proteinBelowEstimate')) questions.push('proteinRange');
  if (raised.has('slotOftenSkipped')) questions.push('slotTiming');

  const m = o.estimate?.method;
  const summary: PlanFitSummary = {
    v: 1,
    asOf: today,
    plan: {
      version: o.plan.version,
      effectiveFrom: o.plan.effectiveFrom,
      sources: { kcal: o.plan.sources.kcal, proteinG: o.plan.sources.proteinG },
    },
    dayTypes: Object.fromEntries(DAY_TYPES.map((dt) => [dt, dayType(o, dt)])) as Record<
      DayType,
      SummaryDayType
    >,
    method: m
      ? {
          energy: m.energy,
          activityFactor: [m.activityFactor[0], m.activityFactor[1]],
          proteinGPerKg: [m.proteinGPerKg[0], m.proteinGPerKg[1]],
        }
      : null,
    training: { ...o.training },
    trend: trend(obs, today),
    signals,
    questions,
    uncertainty: { energyPct: B.uncertaintyEnergyPct },
  };
  return withinBudget(summary);
}

/** Trims extra slot signals (down to one), then the oldest trend points, to `summaryMaxChars`. */
function withinBudget(s: PlanFitSummary): PlanFitSummary {
  let cur = s;
  const over = (x: PlanFitSummary): boolean => JSON.stringify(x).length > B.summaryMaxChars;
  while (over(cur) && cur.signals.filter((x) => x.kind === 'slotOftenSkipped').length > 1) {
    const lastSlot = cur.signals.map((x) => x.kind).lastIndexOf('slotOftenSkipped');
    cur = { ...cur, signals: cur.signals.filter((_, i) => i !== lastSlot) };
  }
  while (over(cur) && cur.trend.length > 0) cur = { ...cur, trend: cur.trend.slice(1) };
  return cur;
}
