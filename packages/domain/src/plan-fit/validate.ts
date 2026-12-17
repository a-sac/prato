import { isIsoDate } from '../dates';
import { SLOT_ORDER } from '../plan-rules/types';
import type { Issue, Result } from '../result';
import { PLAN_FIT_BOUNDS as B } from './bounds';
import { ENERGY_METHODS, PLAN_FIT_KINDS, PLAN_FIT_SOURCES, TRAINING_SOURCES } from './types';
import type { PlanFitDoc } from './types';

/** ADR-017 issue codes. */
export const PLAN_FIT_ISSUE_CODES = [
  'badDate',
  'outOfBounds',
  'notFinite',
  'badShape',
  'tooMany',
  'outOfOrder',
] as const;
export type PlanFitIssueCode = (typeof PLAN_FIT_ISSUE_CODES)[number];

type Obj = Readonly<Record<string, unknown>>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const keysAre = (o: Obj, keys: readonly string[]): boolean => {
  const k = Object.keys(o);
  return k.length === keys.length && keys.every((x) => Object.prototype.hasOwnProperty.call(o, x));
};

/**
 * Checks a stored plan-fit document. Total: never throws; issues carry codes and paths only.
 */
export function validatePlanFitDoc(doc: unknown): Result<PlanFitDoc, 'invalid', PlanFitIssueCode> {
  const issues: Issue<PlanFitIssueCode>[] = [];
  const err = (code: PlanFitIssueCode, path: string, params?: Record<string, number>): void => {
    issues.push(params ? { code, path, params } : { code, path });
  };
  const date = (v: unknown, p: string, nullable = false): void => {
    if (nullable && v === null) return;
    if (typeof v !== 'string') err('badShape', p);
    else if (!isIsoDate(v) || v < B.minDate) err('badDate', p);
  };
  const num = (
    v: unknown,
    p: string,
    b: { readonly min: number; readonly max: number },
    opts: { nullable?: boolean; integer?: boolean; positive?: boolean } = {},
  ): boolean => {
    if (opts.nullable && v === null) return true;
    if (typeof v !== 'number') return (err('badShape', p), false);
    if (!Number.isFinite(v)) return (err('notFinite', p), false);
    if (opts.integer && !Number.isInteger(v)) return (err('badShape', p), false);
    if (v < b.min || v > b.max || (opts.positive && v <= 0))
      return (err('outOfBounds', p, { min: b.min, max: b.max }), false);
    return true;
  };
  const range = (
    v: unknown,
    p: string,
    b: { readonly min: number; readonly max: number },
    positive = false,
  ): void => {
    if (!Array.isArray(v) || v.length !== 2) {
      err('badShape', p);
      return;
    }
    const okLo = num(v[0], `${p}.0`, b, { positive });
    const okHi = num(v[1], `${p}.1`, b, { positive });
    if (okLo && okHi && (v[0] as number) > (v[1] as number)) err('outOfBounds', p);
  };
  const oneOf = (v: unknown, values: readonly unknown[], p: string): void => {
    if (!values.includes(v)) err('badShape', p);
  };

  const observation = (o: unknown, p: string): void => {
    if (!isObj(o) || !keysAre(o, ['at', 'plan', 'estimate', 'training'])) {
      err('badShape', p);
      return;
    }
    date(o.at, `${p}.at`);
    const plan = o.plan;
    const planKeys = ['version', 'effectiveFrom', 'sources', 'slots', 'training', 'rest'];
    if (!isObj(plan) || !keysAre(plan, planKeys)) err('badShape', `${p}.plan`);
    else {
      num(plan.version, `${p}.plan.version`, B.version, { integer: true });
      date(plan.effectiveFrom, `${p}.plan.effectiveFrom`, true);
      const s = plan.sources;
      if (!isObj(s) || !keysAre(s, ['kcal', 'proteinG'])) err('badShape', `${p}.plan.sources`);
      else {
        oneOf(s.kcal, [...PLAN_FIT_SOURCES, null], `${p}.plan.sources.kcal`);
        oneOf(s.proteinG, [...PLAN_FIT_SOURCES, null], `${p}.plan.sources.proteinG`);
      }
      const slots = plan.slots;
      if (
        !Array.isArray(slots) ||
        slots.some((k) => !(SLOT_ORDER as readonly unknown[]).includes(k)) ||
        slots.some(
          (k, i) =>
            i > 0 &&
            SLOT_ORDER.indexOf(k as (typeof SLOT_ORDER)[number]) <=
              SLOT_ORDER.indexOf(slots[i - 1] as (typeof SLOT_ORDER)[number]),
        )
      )
        err('badShape', `${p}.plan.slots`);
      for (const dt of ['training', 'rest'] as const) {
        const d = plan[dt];
        if (!isObj(d) || !keysAre(d, ['kcal', 'proteinG'])) err('badShape', `${p}.plan.${dt}`);
        else {
          num(d.kcal, `${p}.plan.${dt}.kcal`, B.kcal, { nullable: true });
          num(d.proteinG, `${p}.plan.${dt}.proteinG`, B.proteinG, { nullable: true });
        }
      }
    }
    const e = o.estimate;
    if (e !== null) {
      if (!isObj(e) || !keysAre(e, ['training', 'rest', 'method']))
        err('badShape', `${p}.estimate`);
      else {
        for (const dt of ['training', 'rest'] as const) {
          const d = e[dt];
          if (!isObj(d) || !keysAre(d, ['kcal', 'proteinG']))
            err('badShape', `${p}.estimate.${dt}`);
          else {
            range(d.kcal, `${p}.estimate.${dt}.kcal`, B.kcal, true);
            range(d.proteinG, `${p}.estimate.${dt}.proteinG`, B.proteinG, true);
          }
        }
        const m = e.method;
        if (!isObj(m) || !keysAre(m, ['energy', 'activityFactor', 'proteinGPerKg']))
          err('badShape', `${p}.estimate.method`);
        else {
          oneOf(m.energy, ENERGY_METHODS, `${p}.estimate.method.energy`);
          range(m.activityFactor, `${p}.estimate.method.activityFactor`, B.activityFactor);
          range(m.proteinGPerKg, `${p}.estimate.method.proteinGPerKg`, B.proteinGPerKg);
        }
      }
    }
    const t = o.training;
    if (!isObj(t) || !keysAre(t, ['daysPerWeek', 'minutesPerWeek', 'source']))
      err('badShape', `${p}.training`);
    else {
      num(t.daysPerWeek, `${p}.training.daysPerWeek`, B.daysPerWeek, { integer: true });
      num(t.minutesPerWeek, `${p}.training.minutesPerWeek`, B.minutesPerWeek, { integer: true });
      oneOf(t.source, TRAINING_SOURCES, `${p}.training.source`);
    }
  };

  if (!isObj(doc) || !keysAre(doc, ['v', 'timeline', 'prefs']) || doc.v !== 1)
    return { ok: false, error: 'invalid', issues: [{ code: 'badShape', path: '' }] };

  const tl = doc.timeline;
  if (!Array.isArray(tl)) err('badShape', 'timeline');
  else if (tl.length > B.timelineCap) err('tooMany', 'timeline', { max: B.timelineCap });
  else {
    tl.forEach((o: unknown, i) => {
      observation(o, `timeline.${String(i)}`);
    });
    for (let i = 1; i < tl.length; i++) {
      const a: unknown = (tl[i - 1] as Obj | undefined)?.at;
      const b: unknown = (tl[i] as Obj | undefined)?.at;
      if (typeof a === 'string' && typeof b === 'string' && a >= b)
        err('outOfOrder', `timeline.${String(i)}.at`);
    }
  }

  const prefs = doc.prefs;
  if (!isObj(prefs) || !keysAre(prefs, ['enabled', 'ack'])) err('badShape', 'prefs');
  else {
    if (typeof prefs.enabled !== 'boolean') err('badShape', 'prefs.enabled');
    const ack = prefs.ack;
    if (ack !== null) {
      if (!isObj(ack)) err('badShape', 'prefs.ack');
      else if (ack.kind === 'snooze' && keysAre(ack, ['kind', 'until']))
        date(ack.until, 'prefs.ack.until');
      else if (ack.kind === 'reviewed' && keysAre(ack, ['kind', 'planVersion', 'kinds'])) {
        num(ack.planVersion, 'prefs.ack.planVersion', B.version, { integer: true });
        const k = ack.kinds;
        if (
          !Array.isArray(k) ||
          k.length === 0 ||
          k.some((x) => !(PLAN_FIT_KINDS as readonly unknown[]).includes(x)) ||
          new Set(k).size !== k.length
        )
          err('badShape', 'prefs.ack.kinds');
      } else err('badShape', 'prefs.ack');
    }
  }

  return issues.length === 0
    ? { ok: true, value: doc as unknown as PlanFitDoc }
    : { ok: false, error: 'invalid', issues };
}
