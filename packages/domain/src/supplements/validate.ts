import { normaliseName } from '../foods/normalise';
import type { Issue, Result } from '../result';
import { SLOT_ORDER } from '../plan-rules/types';
import { isPlainText } from '../text';
import { DOSE_UNITS, FREQUENCY_KINDS, SUPPLEMENT_BOUNDS as B, TIMINGS } from './bounds';
import type { Supplement, SupplementSpec } from './types';

export const SUPPLEMENT_ISSUE_CODES = [
  'unknownKey',
  'badShape',
  'badText',
  'blank',
  'tooLong',
  'unknownValue',
  'outOfBounds',
  'badStep',
  'notFinite',
  'inconsistent',
  'tooMany',
  'duplicateName',
  'unknownSupplement',
  'badDate',
  'futureDate',
  'tooOld',
  'stopped',
] as const;
export type SupplementIssueCode = (typeof SUPPLEMENT_ISSUE_CODES)[number];
type Obj = Readonly<Record<string, unknown>>;

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const has = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const get = (o: Obj, k: string): unknown => (has(o, k) ? o[k] : undefined);
const len = (s: string): number => Array.from(s).length;

/** Folds accents, case and punctuation: "Vitamina D" and "vitamina  d" share a key. */
export function supplementKey(name: string): string {
  return normaliseName(name);
}

/** Total: never throws. Issues carry codes, paths and numbers only, never user text. */
export function validateSupplementSpec(
  x: unknown,
): Result<SupplementSpec, 'invalid', SupplementIssueCode> {
  const issues: Issue<SupplementIssueCode>[] = [];
  const err = (code: SupplementIssueCode, path: string, params?: Record<string, number>): void => {
    issues.push(params ? { code, path, params } : { code, path });
  };
  const keysOk = (o: Obj, allowed: readonly string[], p: string): void => {
    if (Object.keys(o).some((k) => !allowed.includes(k))) err('unknownKey', p);
  };
  const text = (v: unknown, p: string, max: number): void => {
    if (typeof v !== 'string') err('badShape', p);
    else if (!isPlainText(v)) err('badText', p);
    else if (v.trim() === '') err('blank', p);
    else if (len(v) > max) err('tooLong', p, { max });
  };

  if (!isObj(x)) return { ok: false, error: 'invalid', issues: [{ code: 'badShape', path: '' }] };
  keysOk(x, ['name', 'dose', 'timing', 'frequency', 'notes'], '');

  text(get(x, 'name'), 'name', B.name.max);
  if (get(x, 'notes') !== undefined) text(get(x, 'notes'), 'notes', B.notes.max);

  const dose = get(x, 'dose');
  if (dose !== undefined) {
    if (!isObj(dose)) err('badShape', 'dose');
    else {
      keysOk(dose, ['amount', 'unit'], 'dose');
      const unit = get(dose, 'unit');
      const amount = get(dose, 'amount');
      const unitOk = typeof unit === 'string' && (DOSE_UNITS as readonly string[]).includes(unit);
      if (typeof unit !== 'string') err('badShape', 'dose.unit');
      else if (!unitOk) err('unknownValue', 'dose.unit');
      if (typeof amount !== 'number') err('badShape', 'dose.amount');
      else if (!Number.isFinite(amount)) err('notFinite', 'dose.amount');
      else if (unitOk) {
        const b = B.dose[unit as keyof typeof B.dose];
        const params = { min: b.step, max: b.max, step: b.step };
        const q = amount / b.step;
        if (amount <= 0 || amount > b.max) err('outOfBounds', 'dose.amount', params);
        else if (Math.abs(q - Math.round(q)) > 1e-9) err('badStep', 'dose.amount', params);
      }
    }
  }

  const timing = get(x, 'timing');
  if (!isObj(timing)) err('badShape', 'timing');
  else {
    keysOk(timing, ['at', 'slot'], 'timing');
    const at = get(timing, 'at');
    const slot = get(timing, 'slot');
    if (typeof at !== 'string') err('badShape', 'timing.at');
    else if (!(TIMINGS as readonly string[]).includes(at)) err('unknownValue', 'timing.at');
    else if (at === 'withMeal') {
      if (slot === undefined) err('inconsistent', 'timing.slot');
      else if (typeof slot !== 'string') err('badShape', 'timing.slot');
      else if (
        !(SLOT_ORDER as readonly string[]).includes(slot) ||
        slot === 'preWorkout' ||
        slot === 'postWorkout'
      )
        err('inconsistent', 'timing.slot');
    } else if (slot !== undefined) err('inconsistent', 'timing.slot');
  }

  const freq = get(x, 'frequency');
  if (!isObj(freq)) err('badShape', 'frequency');
  else {
    const kind = get(freq, 'kind');
    if (typeof kind !== 'string') err('badShape', 'frequency.kind');
    else if (!(FREQUENCY_KINDS as readonly string[]).includes(kind))
      err('unknownValue', 'frequency.kind');
    keysOk(freq, kind === 'weekdays' ? ['kind', 'days'] : ['kind'], 'frequency');
    if (kind === 'weekdays') {
      const days = get(freq, 'days');
      if (!Array.isArray(days)) err('badShape', 'frequency.days');
      else if (days.some((d: unknown) => typeof d !== 'number' || !Number.isInteger(d)))
        err('badShape', 'frequency.days');
      else if (days.some((d: number) => d < 0 || d > 6))
        err('outOfBounds', 'frequency.days', { min: 0, max: 6 });
      else if (
        days.length < B.weekdays.min ||
        days.length > B.weekdays.max ||
        days.some((d: number, i: number) => i > 0 && d <= (days[i - 1] as number))
      )
        err('inconsistent', 'frequency.days', B.weekdays);
    }
  }

  return issues.length > 0
    ? { ok: false, error: 'invalid', issues }
    : { ok: true, value: x as unknown as SupplementSpec };
}

/** The full own list after a write: size caps and one active item per name key. */
export function validateSupplementSet(
  items: readonly Supplement[],
): Result<readonly Supplement[], 'invalid', SupplementIssueCode> {
  const issues: Issue<SupplementIssueCode>[] = [];
  const active = items.filter((s) => s.stoppedOn === null);
  if (active.length > B.maxActive)
    issues.push({ code: 'tooMany', path: '', params: { max: B.maxActive } });
  if (items.length > B.maxTotal)
    issues.push({ code: 'tooMany', path: '', params: { max: B.maxTotal } });
  const seen = new Set<string>();
  items.forEach((s, i) => {
    if (s.stoppedOn !== null) return;
    const key = supplementKey(s.spec.name);
    if (seen.has(key)) issues.push({ code: 'duplicateName', path: `[${String(i)}]` });
    seen.add(key);
  });
  return issues.length > 0 ? { ok: false, error: 'invalid', issues } : { ok: true, value: items };
}
