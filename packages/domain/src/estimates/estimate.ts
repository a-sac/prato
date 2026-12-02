import { daysBetween, isIsoDate, type IsoDate } from '../dates';
import { PLAN_BOUNDS } from '../plan-rules/bounds';
import type { ReviewStatus, Target } from '../plan-rules/types';
import type { Result } from '../result';
import { cunningham, mifflinStJeor, tenHaafWeijs } from './bmr';
import { ESTIMATE_BOUNDS as B, ESTIMATE_METHOD, PAL } from './bounds';
import { energyRange, sessionsKcal } from './energy';
import { proteinGPerKg, proteinRange } from './protein';
import { reviewKeyOf, reviewStatusFor } from './review';
import type {
  BmrMethod,
  BodyFatBasis,
  DayEstimate,
  Estimate,
  EstimateError,
  EstimateFlag,
  EstimateInput,
  EstimateIssueCode,
  Measurement,
} from './types';
import {
  ageFrom,
  BAD_TODAY,
  measurementIssues,
  profileIssues,
  type EstimateIssue,
} from './validate';

export interface ReferenceWeight {
  readonly weightKg: number;
  readonly date: IsoDate;
}

/** A present value: `null` (a nullable column, a model's optional field) counts as absent. */
const has = (v: number | null | undefined): v is number => typeof v === 'number';

const round1 = (x: number): number => Math.round(x * 10) / 10;

/** AC3: mean of the weights dated within the 7 days ending at the latest weight entry (0.1 kg). */
export function referenceWeight(entries: readonly Measurement[]): ReferenceWeight | null {
  const weighed: { readonly date: IsoDate; readonly kg: number }[] = [];
  for (const e of entries) if (has(e.weightKg)) weighed.push({ date: e.date, kg: e.weightKg });
  if (weighed.length === 0) return null;
  const date = weighed.map((w) => w.date).reduce((a, b) => (b > a ? b : a));
  const window = weighed.filter((w) => daysBetween(w.date, date) < B.referenceWindowDays);
  const sum = window.reduce((s, w) => s + w.kg, 0);
  return { weightKg: round1(sum / window.length), date };
}

/** The weight recorded with the reading, else the nearest weighing (earlier on ties). */
function weightAround(entries: readonly Measurement[], at: Measurement): number | undefined {
  if (has(at.weightKg)) return at.weightKg;
  let best: Measurement | undefined;
  let bestD = Infinity;
  for (const e of entries) {
    if (!has(e.weightKg)) continue;
    const d = Math.abs(daysBetween(e.date, at.date));
    if (d < bestD || (d === bestD && best !== undefined && e.date < best.date)) {
      best = e;
      bestD = d;
    }
  }
  return best?.weightKg;
}

/**
 * AC3 as amended by ADR-038: the latest body-fat reading is usable up to 90 days before the
 * reference weight date, unless weight moved more than 3 kg since it. `present` says whether any
 * reading existed (for `bodyFatIgnored`).
 */
export function usableBodyFat(
  entries: readonly Measurement[],
  ref: ReferenceWeight,
): { readonly used: BodyFatBasis | null; readonly present: boolean } {
  let latest: Measurement | undefined;
  for (const e of entries)
    if (has(e.bodyFatPct) && (latest === undefined || e.date > latest.date)) latest = e;
  if (latest === undefined || !has(latest.bodyFatPct)) return { used: null, present: false };
  const ageDays = Math.max(0, daysBetween(latest.date, ref.date));
  const w = weightAround(entries, latest);
  const moved =
    w === undefined || Math.abs(w - ref.weightKg) > B.bodyFatMaxWeightChangeKg + B.stepEpsilon;
  if (ageDays > B.bodyFatMaxAgeDays || moved) return { used: null, present: true };
  return { used: { pct: latest.bodyFatPct, date: latest.date, ageDays }, present: true };
}

/** Extra half-width for an older body-fat reading: 0 up to 30 days, linear to 5 % at 90 days. */
export function bodyFatWiden(ageDays: number): number {
  const from = B.bodyFatWidenAfterDays;
  if (ageDays <= from) return 0;
  const span = B.bodyFatMaxAgeDays - from;
  return (B.bodyFatMaxExtraWiden * Math.min(ageDays - from, span)) / span;
}

type EstimateResult = Result<Estimate, EstimateError, EstimateIssueCode>;

function boundsIssues(daily: Estimate['daily']): EstimateIssue[] {
  const issues: EstimateIssue[] = [];
  const days = [
    ['rest', daily.rest] as const,
    ...(daily.training ? [['training', daily.training] as const] : []),
  ];
  for (const [name, day] of days)
    for (const key of ['kcal', 'proteinG'] as const) {
      const b = PLAN_BOUNDS.daily[key];
      const t = day[key];
      // Positive form so NaN targets fail closed.
      if (!(t.min >= b.min && t.max <= b.max))
        issues.push({
          code: 'outOfBounds',
          path: `daily.${name}.${key}`,
          params: { min: b.min, max: b.max },
        });
    }
  return issues;
}

/**
 * AC3–AC8: estimated maintenance energy and protein ranges for rest and training days.
 * Pure (`today` injected). Never writes plan rules; every target is `estimated` and a range.
 */
export function estimateTargets(input: EstimateInput): EstimateResult {
  const { profile, entries, review, today } = input;
  if (!isIsoDate(today)) return { ok: false, error: 'invalid', issues: [BAD_TODAY] };
  const invalid: EstimateIssue[] = [];
  if (profile !== null && profile !== undefined)
    invalid.push(...profileIssues(profile, today, 'profile'));
  if (!Array.isArray(entries)) invalid.push({ code: 'badShape', path: 'entries' });
  else
    for (let i = 0; i < entries.length; i += 1)
      invalid.push(...measurementIssues(entries[i], today, `entries.${String(i)}`));
  if (invalid.length > 0) return { ok: false, error: 'invalid', issues: invalid };

  const ref = referenceWeight(entries);
  if (!profile || !ref) {
    const missing: EstimateIssue[] = [];
    if (!profile) missing.push({ code: 'missing', path: 'profile' });
    if (!ref) missing.push({ code: 'missing', path: 'weight' });
    return { ok: false, error: 'needsInput', issues: missing };
  }

  const kg = ref.weightKg;
  const age = ageFrom(profile.birthYear, today);
  const trains = profile.trainingDay.length > 0;
  const bf = usableBodyFat(entries, ref);

  const bmrs: [BmrMethod, number][] = [
    ['msj', mifflinStJeor(profile.sex, kg, profile.heightCm, age)],
  ];
  if (trains) bmrs.push(['tenHaaf', tenHaafWeijs(profile.sex, kg, profile.heightCm, age)]);
  if (bf.used) bmrs.push(['cunningham', cunningham(kg, bf.used.pct)]);
  const values = bmrs.map(([, v]) => v);
  const bmrMin = Math.min(...values);
  const bmrMax = Math.max(...values);
  const bmrMean = values.reduce((s, v) => s + v, 0) / values.length;

  const pal = PAL[profile.dailyActivity];
  const extraWiden = bf.used ? bodyFatWiden(bf.used.ageDays) : 0;
  const base = { bmrMin, bmrMax, pal, extraWiden };
  const gPerKg = proteinGPerKg(profile.trainingDay);
  const [pMin, pMax] = proteinRange(gPerKg, kg);

  const reviewKey = reviewKeyOf(profile);
  const status: ReviewStatus = reviewStatusFor(
    { key: reviewKey, weightKg: kg, bodyFatPct: bf.used?.pct ?? null },
    review,
  );
  const target = (min: number, max: number): Target => ({
    min,
    max,
    source: 'estimated',
    reviewStatus: status,
    method: ESTIMATE_METHOD,
  });
  const day = (sessions: readonly [number, number]): DayEstimate => {
    const [min, max] = energyRange({ ...base, sessions });
    return { kcal: target(min, max), proteinG: target(pMin, pMax) };
  };
  const daily: Estimate['daily'] = trains
    ? { rest: day([0, 0]), training: day(sessionsKcal(profile.trainingDay, kg)) }
    : { rest: day([0, 0]) };

  const out = boundsIssues(daily);
  if (out.length > 0) return { ok: false, error: 'unavailable', issues: out };

  const flags: EstimateFlag[] = [];
  if (daysBetween(ref.date, today) > B.staleWeightDays) flags.push('staleWeight');
  if (bf.present && !bf.used) flags.push('bodyFatIgnored');
  if (extraWiden > 0) flags.push('bodyFatWidened');
  if (bmrMax - bmrMin > B.methodsDisagreePct * bmrMean) flags.push('methodsDisagree');
  if (trains && age > B.tenHaafMaxAge) flags.push('ageExtrapolated');

  return {
    ok: true,
    value: {
      daily,
      bmr: { min: Math.round(bmrMin), max: Math.round(bmrMax), methods: bmrs.map(([m]) => m) },
      basis: {
        weightKg: kg,
        weightDate: ref.date,
        bodyFatUsed: bf.used,
        ageYears: age,
        pal,
        proteinGPerKg: gPerKg,
        trainingDaysPerWeek: profile.trainingDaysPerWeek,
      },
      flags,
      reviewKey,
    },
  };
}
