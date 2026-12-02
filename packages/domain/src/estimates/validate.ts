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
  if (b.step !== undefined && !onStep(x, b.step))
    return [{ code: 'badStep', path, params: { step: b.step } }];
  return [];
}

function oneOf(x: unknown, values: readonly string[], path: string): EstimateIssue[] {
  return typeof x === 'string' && values.includes(x) ? [] : [{ code: 'outOfBounds', path }];
}

/** Issues for one measurement (AC1), paths prefixed with `prefix`. */
export function measurementIssues(m: Measurement, today: IsoDate, prefix = ''): EstimateIssue[] {
  const issues: EstimateIssue[] = [];
  const p = (s: string): string => at(prefix, s);
  if (!isIsoDate(m.date) || m.date < B.minDate) issues.push({ code: 'badDate', path: p('date') });
  else if (m.date > today) issues.push({ code: 'futureDate', path: p('date') });
  const fields = [
    ['weightKg', B.weightKg],
    ['bodyFatPct', B.bodyFatPct],
    ['waistCm', B.waistCm],
  ] as const;
  let present = 0;
  for (const [key, b] of fields) {
    const v: unknown = m[key];
    if (v === undefined || v === null) continue;
    present += 1;
    issues.push(...numberIssues(v, p(key), b));
  }
  if (present === 0) issues.push({ code: 'emptyMeasurement', path: p('') });
  return issues;
}

/** AC1: a dated measurement with at least one value within `ESTIMATE_BOUNDS`. */
export function validateMeasurement(
  m: Measurement,
  today: IsoDate,
): Result<Measurement, 'invalid', EstimateIssueCode> {
  const issues = measurementIssues(m, today);
  return issues.length === 0 ? { ok: true, value: m } : { ok: false, error: 'invalid', issues };
}

/** Age used by the equations: a mid-year estimate from the birth year (AC3). */
export function ageFrom(birthYear: number, today: IsoDate): number {
  return Number(today.slice(0, 4)) - birthYear - 0.5;
}

/** Issues for the estimate profile (AC2), paths prefixed with `prefix`. */
export function profileIssues(pr: EstimateProfile, today: IsoDate, prefix = ''): EstimateIssue[] {
  const issues: EstimateIssue[] = [];
  const p = (s: string): string => at(prefix, s);
  issues.push(...oneOf(pr.sex, SEXES, p('sex')));
  const year = Number(today.slice(0, 4));
  const by = pr.birthYear;
  if (typeof by !== 'number' || !Number.isFinite(by))
    issues.push({ code: 'notFinite', path: p('birthYear') });
  else if (!Number.isInteger(by))
    issues.push({ code: 'badStep', path: p('birthYear'), params: { step: 1 } });
  else {
    const age = ageFrom(by, today);
    if (age < B.ageYears.min || age > B.ageYears.max)
      issues.push({
        code: 'outOfBounds',
        path: p('birthYear'),
        params: { min: year - B.ageYears.max, max: year - B.ageYears.min - 1 },
      });
  }
  issues.push(...numberIssues(pr.heightCm, p('heightCm'), B.heightCm));
  issues.push(...oneOf(pr.dailyActivity, DAILY_ACTIVITIES, p('dailyActivity')));

  const sessions: unknown = pr.trainingDay;
  const list = Array.isArray(sessions) ? (sessions as EstimateProfile['trainingDay']) : null;
  if (list === null) issues.push({ code: 'outOfBounds', path: p('trainingDay') });
  else {
    const S = B.session;
    if (list.length > S.maxSessions)
      issues.push({ code: 'tooMany', path: p('trainingDay'), params: { max: S.maxSessions } });
    list.forEach((s, i) => {
      const sp = p(`trainingDay.${String(i)}`);
      issues.push(...oneOf(s.kind, SESSION_KINDS, at(sp, 'kind')));
      issues.push(...oneOf(s.intensity, INTENSITIES, at(sp, 'intensity')));
      issues.push(...numberIssues(s.minutes, at(sp, 'minutes'), { ...S.minutes, step: 1 }));
    });
    const total = list.reduce((t, s) => t + s.minutes, 0);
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

/** AC2: the profile the equations need; no estimate for minors. */
export function validateEstimateProfile(
  pr: EstimateProfile,
  today: IsoDate,
): Result<EstimateProfile, 'invalid', EstimateIssueCode> {
  const issues = profileIssues(pr, today);
  return issues.length === 0 ? { ok: true, value: pr } : { ok: false, error: 'invalid', issues };
}
