import { addDays, isIsoDate, type IsoDate } from '../dates';
import { dailyTargetsFor } from '../plan-rules/tolerance';
import { SLOT_ORDER, type DayType, type PlanRulesContent, type Target } from '../plan-rules/types';
import type { Result } from '../result';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import {
  ENERGY_METHODS,
  type DerivedCompleteness,
  type EnergyMethod,
  type Observation,
  type ObserveInput,
  type PlanDayValues,
  type PlanFitEstimate,
  type PlanFitSource,
  type Range,
  type Timeline,
  type TrainingLoad,
} from './types';

type Macro = 'kcal' | 'proteinG';

/** Rounds to a multiple of `step`, without float tails (`0.1 * 3` → `0.3`). */
export function roundTo(x: number, step: number): number {
  return Number((Math.round(x / step) * step).toPrecision(12));
}

const clamp = (x: number, min: number, max: number): number => Math.min(max, Math.max(min, x));

/** The stored daily block a day type reads (`training` falls back to `rest`). */
const blockOf = (content: PlanRulesContent, dt: DayType): DayType =>
  dt === 'training' && content.daily.training ? 'training' : 'rest';

/**
 * The source of one day type's target. A `derived` target counts as complete only when the input
 * says so (fail closed); otherwise it is `derivedPartial`.
 */
function daySource(
  content: PlanRulesContent,
  dt: DayType,
  m: Macro,
  complete: DerivedCompleteness | undefined,
): PlanFitSource {
  const s = dailyTargetsFor(content, dt)[m]?.source ?? null;
  if (s !== 'derived') return s;
  return complete?.[blockOf(content, dt)]?.[m] === true ? 'derived' : 'derivedPartial';
}

/**
 * A plan target counts only when it comes from the dietitian or from the plan's own foods with
 * every slot and equivalent resolved. A partial derived target undercounts the plan, so it is not
 * comparable (`null`, unknown), never compared as if complete.
 */
function planValue(t: Target | undefined, source: PlanFitSource, m: Macro): number | null {
  if (!t || (source !== 'dietitian' && source !== 'derived')) return null;
  const mid = (t.min + t.max) / 2;
  if (!Number.isFinite(mid)) return null;
  const v = roundTo(mid, B[m].round);
  return v >= B[m].min && v <= B[m].max ? v : null;
}

function planDay(
  content: PlanRulesContent,
  dt: DayType,
  complete: DerivedCompleteness | undefined,
): PlanDayValues {
  const t = dailyTargetsFor(content, dt);
  return {
    kcal: planValue(t.kcal, daySource(content, dt, 'kcal', complete), 'kcal'),
    proteinG: planValue(t.proteinG, daySource(content, dt, 'proteinG', complete), 'proteinG'),
  };
}

function sourceOf(
  content: PlanRulesContent,
  m: Macro,
  complete: DerivedCompleteness | undefined,
): PlanFitSource {
  const a = daySource(content, 'training', m, complete);
  const b = daySource(content, 'rest', m, complete);
  if (a === b) return a;
  if (a === null) return b;
  if (b === null) return a;
  // A partial derived target on either side is the more telling fact: say so, not `mixed`.
  if (a === 'derivedPartial' || b === 'derivedPartial') return 'derivedPartial';
  return 'mixed';
}

/** A sorted, rounded range inside `[min, max]`, or `null`. */
function range(r: unknown, b: { min: number; max: number; round: number }): Range | null {
  if (!Array.isArray(r) || r.length !== 2) return null;
  const [x, y] = r as unknown[];
  if (typeof x !== 'number' || typeof y !== 'number') return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const lo = roundTo(Math.min(x, y), b.round);
  const hi = roundTo(Math.max(x, y), b.round);
  return lo >= b.min && hi <= b.max ? [lo, hi] : null;
}

interface LooseRanges {
  readonly kcal?: unknown;
  readonly proteinG?: unknown;
}
/** The estimate as it may arrive at runtime (the server maps it; nothing is trusted). */
interface LooseEstimate {
  readonly training?: LooseRanges;
  readonly rest?: LooseRanges;
  readonly method?: {
    readonly energy?: unknown;
    readonly activityFactor?: unknown;
    readonly proteinGPerKg?: unknown;
  };
}

const isEnergyMethod = (v: unknown): v is EnergyMethod =>
  (ENERGY_METHODS as readonly unknown[]).includes(v);

/** The estimate rounded; `null` when any part is missing or implausible (no claim without data). */
function estimateOf(input: PlanFitEstimate | null): PlanFitEstimate | null {
  if (!input) return null;
  const e = input as LooseEstimate;
  const tk = range(e.training?.kcal, B.kcal);
  const tp = range(e.training?.proteinG, B.proteinG);
  const rk = range(e.rest?.kcal, B.kcal);
  const rp = range(e.rest?.proteinG, B.proteinG);
  const af = range(e.method?.activityFactor, B.activityFactor);
  const pk = range(e.method?.proteinGPerKg, B.proteinGPerKg);
  const energy = e.method?.energy;
  if (!tk || !tp || !rk || !rp || !af || !pk) return null;
  if (!isEnergyMethod(energy)) return null;
  // A zero lower bound gives no meaningful gap.
  if (tk[0] <= 0 || rk[0] <= 0 || tp[0] <= 0 || rp[0] <= 0) return null;
  return {
    training: { kcal: tk, proteinG: tp },
    rest: { kcal: rk, proteinG: rp },
    method: { energy, activityFactor: af, proteinGPerKg: pk },
  };
}

function trainingOf(t: TrainingLoad): TrainingLoad {
  const days = Number.isFinite(t.daysPerWeek) ? t.daysPerWeek : 0;
  const min = Number.isFinite(t.minutesPerWeek) ? t.minutesPerWeek : 0;
  return {
    daysPerWeek: clamp(Math.round(days), B.daysPerWeek.min, B.daysPerWeek.max),
    minutesPerWeek: clamp(
      roundTo(min, B.minutesPerWeek.round),
      B.minutesPerWeek.min,
      B.minutesPerWeek.max,
    ),
    source: t.source === 'week' ? 'week' : 'routine',
  };
}

/** An integer version inside the bounds (non-finite → the minimum), so the stored doc validates. */
function versionOf(v: number): number {
  return Number.isFinite(v) ? clamp(Math.round(v), B.version.min, B.version.max) : B.version.min;
}

/** A plausible ISO date on or after `minDate`, or `null` (a back-dated plan or a year typo). */
const effectiveFromOf = (v: unknown): IsoDate | null => (isIsoDate(v) && v >= B.minDate ? v : null);

/**
 * One rounded observation of the active plan, the estimate and the training load. Total: values
 * outside `PLAN_FIT_BOUNDS` become `null` (unknown), never a claim.
 */
export function observe(input: ObserveInput): Observation {
  const { content, derivedComplete } = input.plan;
  const kinds = new Set(content.slots.map((s) => s.kind));
  return {
    at: input.at,
    plan: {
      version: versionOf(input.plan.version),
      effectiveFrom: effectiveFromOf(input.plan.effectiveFrom),
      sources: {
        kcal: sourceOf(content, 'kcal', derivedComplete),
        proteinG: sourceOf(content, 'proteinG', derivedComplete),
      },
      slots: SLOT_ORDER.filter((k) => kinds.has(k)),
      training: planDay(content, 'training', derivedComplete),
      rest: planDay(content, 'rest', derivedComplete),
    },
    estimate: estimateOf(input.estimate),
    training: trainingOf(input.training),
  };
}

function gap(obs: Observation, m: Macro): number | null {
  const e = obs.estimate;
  if (!e) return null;
  const d = obs.training.daysPerWeek;
  let plan = 0;
  let est = 0;
  for (const [dt, w] of [
    ['training', d],
    ['rest', 7 - d],
  ] as const) {
    if (w === 0) continue;
    const p = obs.plan[dt][m];
    if (p === null) return null;
    plan += w * p;
    est += w * e[dt][m][0];
  }
  return est > 0 ? (est - plan) / est : null;
}

/**
 * `1 − planWeek / estLoWeek`, both weighted by training days. Positive when the plan sits below
 * the bottom of the estimate; `null` when an input is missing.
 */
export function energyGap(obs: Observation): number | null {
  return gap(obs, 'kcal');
}

export function proteinGap(obs: Observation): number | null {
  return gap(obs, 'proteinG');
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
  );
}

/** Same plan, estimate and training (ignoring `at`). */
export function sameObservation(a: Observation, b: Observation): boolean {
  return deepEqual({ ...a, at: '' }, { ...b, at: '' });
}

/**
 * Appends `obs` when it differs from the last entry (ignoring `at`), so appending the same value
 * twice equals appending it once. Keeps the newest entry older than the horizon as an anchor and
 * at most `timelineCap` entries.
 */
export function appendObservation(
  timeline: Timeline,
  obs: Observation,
): Result<Timeline, 'outOfOrder'> {
  const last = timeline[timeline.length - 1];
  if (last && sameObservation(last, obs)) return { ok: true, value: timeline };
  if (last && last.at >= obs.at) return { ok: false, error: 'outOfOrder' };
  const next = [...timeline, obs];
  const horizon = addDays(obs.at, -B.horizonDays);
  let anchor = -1;
  next.forEach((o, i) => {
    if (o.at < horizon) anchor = i;
  });
  const kept = anchor > 0 ? next.slice(anchor) : next;
  return { ok: true, value: kept.slice(Math.max(0, kept.length - B.timelineCap)) };
}

/**
 * Records today's observation (025d): like `appendObservation`, but a second change on the same
 * day replaces that day's entry (each day holds one change point, the newest wins), and a replaced
 * entry equal to the one before it is dropped. `changed` is false, and `timeline` the same
 * reference, when nothing needs writing. `outOfOrder` only for an entry older than the last.
 */
export function recordObservation(
  timeline: Timeline,
  obs: Observation,
): Result<{ readonly timeline: Timeline; readonly changed: boolean }, 'outOfOrder'> {
  const last = timeline[timeline.length - 1];
  if (last && sameObservation(last, obs)) return { ok: true, value: { timeline, changed: false } };
  const base = last?.at === obs.at ? timeline.slice(0, -1) : timeline;
  const r = appendObservation(base, obs);
  return r.ok ? { ok: true, value: { timeline: r.value, changed: true } } : r;
}
