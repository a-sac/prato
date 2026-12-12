import { isIsoDate, type IsoDate } from '../dates';
import type { Issue, Result } from '../result';
import { ESTIMATE_BOUNDS as B } from './bounds';
import {
  DAILY_ACTIVITIES,
  INTENSITIES,
  SESSION_KINDS,
  SEXES,
  type EstimateIssueCode,
  type EstimateProfile,
  type Measurement,
} from './types';

export type EstimateIssue = Issue<EstimateIssueCode>;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
/** A present measurement value: `null` and `undefined` both mean absent. */
const isNum = (v: unknown): v is number => typeof v === 'number';

const at = (prefix: string, path: string): string =>
  prefix === '' ? path : path === '' ? prefix : `${prefix}.${path}`;

function onStep(x: number, step: number): boolean {
  const q = x / step;
  return Math.abs(q - Math.round(q)) < B.stepEpsilon;
}

/** Finite, within [min, max], on `step` (an integer when step is 1). */
function numberIssues(
  x: unknown,
  path: string,
  b: { readonly min: number; readonly max: number; readonly step?: number },
): EstimateIssue[] {
  if (typeof x !== 'number' || !Number.isFinite(x)) return [{ code: 'notFinite', path }];
  if (x < b.min || x > b.max)
    return [{ code: 'outOfBounds', path, params: { min: b.min, max: b.max } }];
  // Step 1 means an exact integer: these go to `smallint` columns and the review key.
  if (b.step !== undefined && (b.step === 1 ? !Number.isInteger(x) : !onStep(x, b.step)))
    return [{ code: 'badStep', path, params: { step: b.step } }];
  return [];
}

function oneOf(x: unknown, values: readonly string[], path: string): EstimateIssue[] {
  return typeof x === 'string' && values.includes(x) ? [] : [{ code: 'outOfBounds', path }];
}

/** A malformed injected `today` fails closed: no gate may be skipped on a NaN year. */
export const BAD_TODAY: EstimateIssue = { code: 'badDate', path: 'today' };

/** Issues for one measurement (AC1), paths prefixed with `prefix`. `null` values count as absent. */
export function measurementIssues(m: unknown, today: IsoDate, prefix = ''): EstimateIssue[] {
  const p = (s: string): string => at(prefix, s);
  if (!isIsoDate(today)) return [BAD_TODAY];
  if (!isObj(m)) return [{ code: 'badShape', path: p('') }];
  const issues: EstimateIssue[] = [];
  const date = m.date;
  if (typeof date !== 'string' || !isIsoDate(date) || date < B.minDate)
    issues.push({ code: 'badDate', path: p('date') });
  else if (date > today) issues.push({ code: 'futureDate', path: p('date') });
  let present = 0;
  for (const [key, b] of MEASUREMENT_FIELDS) {
    const v = m[key];
    if (v === undefined || v === null) continue;
    present += 1;
    issues.push(...numberIssues(v, p(key), b));
  }
  if (present === 0) issues.push({ code: 'emptyMeasurement', path: p('') });
  return issues;
}

const MEASUREMENT_FIELDS = [
  ['weightKg', B.weightKg],
  ['bodyFatPct', B.bodyFatPct],
  ['waistCm', B.waistCm],
] as const;

/** A copy with only the known fields; absent (`null`/`undefined`) values are dropped. */
function normaliseMeasurement(m: Obj): Measurement {
  const out: { date: IsoDate; weightKg?: number; bodyFatPct?: number; waistCm?: number } = {
    date: m.date as IsoDate,
  };
  for (const [key] of MEASUREMENT_FIELDS) {
    const v = m[key];
    if (isNum(v)) out[key] = v;
  }
  return out;
}

/**
 * AC1: a dated measurement with at least one value within `ESTIMATE_BOUNDS`. Takes untrusted
 * input; `value` holds only the known fields (no extra keys, no nulls).
 */
export function validateMeasurement(
  m: unknown,
  today: IsoDate,
): Result<Measurement, 'invalid', EstimateIssueCode> {
  const issues = measurementIssues(m, today);
  return issues.length === 0 && isObj(m)
    ? { ok: true, value: normaliseMeasurement(m) }
    : { ok: false, error: 'invalid', issues };
}

/** Age used by the equations: a mid-year estimate from the birth year (AC3). */
export function ageFrom(birthYear: number, today: IsoDate): number {
  return Number(today.slice(0, 4)) - birthYear - 0.5;
}

/** Issues for the estimate profile (AC2), paths prefixed with `prefix`. */
export function profileIssues(pr: unknown, today: IsoDate, prefix = ''): EstimateIssue[] {
  const p = (s: string): string => at(prefix, s);
  if (!isIsoDate(today)) return [BAD_TODAY];
  if (!isObj(pr)) return [{ code: 'badShape', path: p('') }];
  const issues: EstimateIssue[] = [];
  issues.push(...oneOf(pr.sex, SEXES, p('sex')));
  const year = Number(today.slice(0, 4));
  const by = pr.birthYear;
  if (typeof by !== 'number' || !Number.isFinite(by))
    issues.push({ code: 'notFinite', path: p('birthYear') });
  else if (!Number.isInteger(by))
    issues.push({ code: 'badStep', path: p('birthYear'), params: { step: 1 } });
  else {
    const age = ageFrom(by, today);
    // Positive form so a NaN age fails closed.
    if (!(age >= B.ageYears.min && age <= B.ageYears.max))
      issues.push({
        code: 'outOfBounds',
        path: p('birthYear'),
        params: { min: year - B.ageYears.max, max: year - B.ageYears.min - 1 },
      });
  }
  issues.push(...numberIssues(pr.heightCm, p('heightCm'), B.heightCm));
  issues.push(...oneOf(pr.dailyActivity, DAILY_ACTIVITIES, p('dailyActivity')));

  const sessions: unknown = pr.trainingDay;
  const list: readonly unknown[] | null = Array.isArray(sessions) ? sessions : null;
  if (list === null) issues.push({ code: 'outOfBounds', path: p('trainingDay') });
  else {
    const S = B.session;
    if (list.length > S.maxSessions)
      issues.push({ code: 'tooMany', path: p('trainingDay'), params: { max: S.maxSessions } });
    let total = 0;
    // A plain loop so sparse arrays visit their holes (as `undefined`, a bad shape).
    for (let i = 0; i < list.length; i += 1) {
      const s = list[i];
      const sp = p(`trainingDay.${String(i)}`);
      if (!isObj(s)) {
        issues.push({ code: 'badShape', path: sp });
        continue;
      }
      issues.push(...oneOf(s.kind, SESSION_KINDS, at(sp, 'kind')));
      issues.push(...oneOf(s.intensity, INTENSITIES, at(sp, 'intensity')));
      issues.push(...numberIssues(s.minutes, at(sp, 'minutes'), { ...S.minutes, step: 1 }));
      total += isNum(s.minutes) ? s.minutes : 0;
    }
    if (Number.isFinite(total) && total > S.maxTotalMinutes)
      issues.push({
        code: 'outOfBounds',
        path: p('trainingDay'),
        params: { max: S.maxTotalMinutes },
      });
  }

  const dpw = numberIssues(pr.trainingDaysPerWeek, p('trainingDaysPerWeek'), {
    ...B.trainingDaysPerWeek,
    step: 1,
  });
  issues.push(...dpw);
  if (dpw.length === 0 && list !== null && (pr.trainingDaysPerWeek === 0) !== (list.length === 0))
    issues.push({ code: 'inconsistent', path: p('trainingDaysPerWeek') });
  return issues;
}

/** A copy with only the known fields (no id, name or free text survives validation). */
function normaliseProfile(pr: Obj): EstimateProfile {
  const v = pr as unknown as EstimateProfile;
  return {
    sex: v.sex,
    birthYear: v.birthYear,
    heightCm: v.heightCm,
    dailyActivity: v.dailyActivity,
    trainingDay: v.trainingDay.map((s) => ({
      kind: s.kind,
      minutes: s.minutes,
      intensity: s.intensity,
    })),
    trainingDaysPerWeek: v.trainingDaysPerWeek,
  };
}

/**
 * AC2: the profile the equations need; no estimate for minors. Takes untrusted input; `value`
 * holds only the known fields.
 */
export function validateEstimateProfile(
  pr: unknown,
  today: IsoDate,
): Result<EstimateProfile, 'invalid', EstimateIssueCode> {
  const issues = profileIssues(pr, today);
  return issues.length === 0 && isObj(pr)
    ? { ok: true, value: normaliseProfile(pr) }
    : { ok: false, error: 'invalid', issues };
}
