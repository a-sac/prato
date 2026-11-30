import type { Issue } from '../result';
import { isPlainText } from '../text';
import { PLAN_BOUNDS as B } from './bounds';
import { DAY_TYPES, MACRO_KEYS, SLOT_ORDER } from './types';

export const PLAN_ISSUE_CODES = [
  'outOfBounds',
  'notFinite',
  'badStep',
  'badShape',
  'unknownGroup',
  'duplicateId',
  'emptyGroup',
  'duplicateFood',
  'slotClash',
  'emptyDayTypes',
  'ruleNoBound',
  'minAboveMax',
  'tooMany',
  'tooLong',
  'blank',
  'badSlug',
  'estimateNotRange',
  'unknownKey',
  'badText',
] as const;
export type PlanIssueCode = (typeof PLAN_ISSUE_CODES)[number];

export const PLAN_WARNING_CODES = ['lowDailyEnergy', 'macroEnergyMismatch'] as const;
export type PlanWarningCode = (typeof PLAN_WARNING_CODES)[number];

export interface ValidationResult {
  readonly ok: boolean;
  readonly errors: readonly Issue<PlanIssueCode>[];
  readonly warnings: readonly Issue<PlanWarningCode>[];
}

interface Range {
  readonly min: number;
  readonly max: number;
}
type Obj = Readonly<Record<string, unknown>>;
const SOURCES: readonly string[] = ['dietitian', 'derived', 'estimated'];
const REVIEW: readonly string[] = ['pending', 'confirmedByDietitian'];
/** Allowed keys per object kind, mirroring `types.ts`; anything else is `unknownKey`. */
const ROOT_KEYS: readonly string[] = ['groups', 'slots', 'daily', 'rules', 'tolerance', 'notes'];
const GROUP_KEYS: readonly string[] = ['id', 'name', 'equivalents'];
const EQUIVALENT_KEYS: readonly string[] = ['food', 'grams', 'measure', 'foodId'];
const SLOT_KEYS: readonly string[] = ['kind', 'dayTypes', 'exchanges', 'targets', 'notes'];
const EXCHANGE_KEYS: readonly string[] = ['groupId', 'portions'];
const TARGET_KEYS: readonly string[] = ['min', 'max', 'source', 'reviewStatus', 'method'];
const SUBJECT_KEYS: readonly string[] = ['type', 'id'];
const NOTE_RULE_KEYS: readonly string[] = ['kind', 'id', 'text'];
const COUNT_RULE_KEYS: readonly string[] = [...NOTE_RULE_KEYS, 'subject', 'per', 'min', 'max'];
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * Bounds-checks every number, string and reference in a plan. Total over `unknown`: a missing or
 * mistyped container is reported as `badShape` at its path and not descended into, so malformed
 * model-provided JSON yields issues, never an exception. Every object is also checked against its
 * allowed key set: extra properties are one `unknownKey` error at that object's path (the key names
 * are not echoed), so `ok: true` means the input holds only known, bounded fields. Every string is
 * also plain text (`isPlainText`; `badText` otherwise, before `blank`/`tooLong`; LF allowed only in
 * `notes`), so `ok: true` content is safe to persist as-is, and safe to show inline except LF in
 * `notes`: renderers must pass notes through `toDigestLine` or show them as a separate block, never
 * inline them raw in a one-line digest entry. Nothing is stripped or normalised: the validator only
 * rejects. Reports all
 * issues in document order. Issues carry only codes, paths and numeric params, never plan text.
 */
export function validatePlanRules(content: unknown): ValidationResult {
  const errors: Issue<PlanIssueCode>[] = [];
  const warnings: Issue<PlanWarningCode>[] = [];
  const err = (code: PlanIssueCode, path: string, params?: Record<string, number>) => {
    errors.push(params ? { code, path, params } : { code, path });
  };

  const obj = (v: unknown, p: string, allowed?: readonly string[]): Obj | undefined => {
    if (!isObj(v)) {
      err('badShape', p);
      return undefined;
    }
    if (allowed) onlyKeys(v, p, allowed);
    return v;
  };
  /** One `unknownKey` at `p` if `o` has any property outside `allowed`. */
  const onlyKeys = (o: Obj, p: string, allowed: readonly string[]) => {
    if (Object.keys(o).some((k) => !allowed.includes(k))) err('unknownKey', p);
  };
  const arr = (v: unknown, p: string): readonly unknown[] | undefined => {
    if (Array.isArray(v)) return v as unknown[];
    err('badShape', p);
    return undefined;
  };
  const num = (v: unknown, p: string, r: Range, exclusiveMin = false): number | undefined => {
    if (typeof v !== 'number') err('badShape', p);
    else if (!Number.isFinite(v)) err('notFinite', p);
    else if (v < r.min || (exclusiveMin && v === r.min) || v > r.max)
      err('outOfBounds', p, { min: r.min, max: r.max });
    else return v;
    return undefined;
  };
  const stepped = (v: number | undefined, p: string, step: number) => {
    if (v === undefined) return undefined;
    const k = v / step;
    if (Math.abs(k - Math.round(k)) > B.stepEpsilon) err('badStep', p, { step });
    else return v;
    return undefined;
  };
  /** `lines`: multi-line notes, where LF is allowed (ADR). */
  const text = (v: unknown, p: string, max: number, required: boolean, lines = false) => {
    if (typeof v !== 'string') err('badShape', p);
    else if (!isPlainText(v, { lineBreaks: lines })) err('badText', p);
    else if (required && v.trim() === '') err('blank', p);
    else if (v.length > max) err('tooLong', p, { max });
  };
  const optText = (v: unknown, p: string, max: number, lines = false) => {
    if (v !== undefined) text(v, p, max, false, lines);
  };
  const slug = (v: unknown, p: string) => {
    if (typeof v !== 'string' || !B.slug.test(v)) err('badSlug', p);
  };
  const oneOf = (v: unknown, p: string, list: readonly string[]) => {
    if (typeof v !== 'string' || !list.includes(v)) err('badShape', p);
  };
  const cap = <T>(list: readonly T[], p: string, max: number): readonly T[] => {
    if (list.length > max) err('tooMany', p, { max });
    return list.slice(0, max);
  };
  /** An array container, capped; `badShape` (and nothing to iterate) when not an array. */
  const list = (v: unknown, p: string, max: number): readonly unknown[] => {
    const a = arr(v, p);
    return a ? cap(a, p, max) : [];
  };
  /** Records `id` in `ids`; reports `duplicateId` if it was already there. */
  const unique = (id: unknown, p: string, ids: Set<string>) => {
    if (typeof id !== 'string') return;
    if (ids.has(id)) err('duplicateId', p);
    ids.add(id);
  };

  const target = (v: unknown, p: string, r: Range) => {
    const t = obj(v, p, TARGET_KEYS);
    if (!t) return;
    const lo = num(t.min, `${p}.min`, r);
    const hi = num(t.max, `${p}.max`, r);
    oneOf(t.source, `${p}.source`, SOURCES);
    oneOf(t.reviewStatus, `${p}.reviewStatus`, REVIEW);
    optText(t.method, `${p}.method`, B.text.name);
    if (lo !== undefined && hi !== undefined) {
      if (lo > hi) err('minAboveMax', p);
      else if (t.source === 'estimated' && lo === hi) err('estimateNotRange', p);
    }
  };

  const targets = (
    v: unknown,
    p: string,
    bounds: Record<(typeof MACRO_KEYS)[number], Range>,
  ): Obj | undefined => {
    const m = obj(v, p, MACRO_KEYS);
    if (!m) return undefined;
    for (const k of MACRO_KEYS) {
      if (m[k] !== undefined) target(m[k], `${p}.${k}`, bounds[k]);
    }
    const mid = (t: unknown) =>
      isObj(t) && fin(t.min) && fin(t.max) ? (t.min + t.max) / 2 : undefined;
    const [kcal, pr, cb, fat] = [m.kcal, m.proteinG, m.carbsG, m.fatG].map(mid);
    if (kcal === undefined || pr === undefined || cb === undefined || fat === undefined) return m;
    const atwater = 4 * pr + 4 * cb + 9 * fat + 2 * (mid(m.fibreG) ?? 0);
    if (Math.abs(atwater - kcal) / kcal > B.macroEnergyMismatch)
      warnings.push({ code: 'macroEnergyMismatch', path: p });
    return m;
  };

  const group = (v: unknown, p: string, ids: Set<string>) => {
    const g = obj(v, p, GROUP_KEYS);
    if (!g) return;
    slug(g.id, `${p}.id`);
    unique(g.id, `${p}.id`, ids);
    text(g.name, `${p}.name`, B.text.name, true);
    const eqs = arr(g.equivalents, `${p}.equivalents`);
    if (!eqs) return;
    if (eqs.length === 0) err('emptyGroup', `${p}.equivalents`);
    const foods = new Set<string>();
    cap(eqs, `${p}.equivalents`, B.maxEquivalents).forEach((ev, j) => {
      const q = `${p}.equivalents[${String(j)}]`;
      const e = obj(ev, q, EQUIVALENT_KEYS);
      if (!e) return;
      text(e.food, `${q}.food`, B.text.name, true);
      const key = typeof e.food === 'string' ? e.food.trim().toLowerCase() : '';
      if (key !== '' && foods.has(key)) err('duplicateFood', `${q}.food`);
      foods.add(key);
      num(e.grams, `${q}.grams`, B.grams, true);
      optText(e.measure, `${q}.measure`, B.text.name);
      optText(e.foodId, `${q}.foodId`, B.text.name);
    });
  };

  const slot = (v: unknown, p: string, known: Set<string>, taken: Set<string>) => {
    const s = obj(v, p, SLOT_KEYS);
    if (!s) return;
    oneOf(s.kind, `${p}.kind`, SLOT_ORDER);
    const days = arr(s.dayTypes, `${p}.dayTypes`);
    if (days) {
      if (days.length === 0) err('emptyDayTypes', `${p}.dayTypes`);
      let clash = false;
      for (const [j, d] of cap(days, `${p}.dayTypes`, DAY_TYPES.length).entries()) {
        oneOf(d, `${p}.dayTypes[${String(j)}]`, DAY_TYPES);
        // Only known strings form a key: coercing an arbitrary object (e.g. `{ toString: 1 }`) throws.
        if (typeof s.kind !== 'string' || typeof d !== 'string') continue;
        const key = `${s.kind}:${d}`;
        if (taken.has(key)) clash = true;
        taken.add(key);
      }
      if (clash) err('slotClash', p);
    }
    const used = new Set<string>();
    list(s.exchanges, `${p}.exchanges`, B.maxExchanges).forEach((xv, j) => {
      const q = `${p}.exchanges[${String(j)}]`;
      const x = obj(xv, q, EXCHANGE_KEYS);
      if (!x) return;
      const id = typeof x.groupId === 'string' ? x.groupId : undefined;
      if (id === undefined || !known.has(id)) err('unknownGroup', `${q}.groupId`);
      else if (used.has(id)) err('duplicateId', `${q}.groupId`);
      if (id !== undefined) used.add(id);
      stepped(num(x.portions, `${q}.portions`, B.portions, true), `${q}.portions`, B.portions.step);
    });
    if (s.targets !== undefined) targets(s.targets, `${p}.targets`, B.slot);
    optText(s.notes, `${p}.notes`, B.text.notes, true);
  };

  const countRule = (r: Obj, p: string, known: Set<string>) => {
    const sub = obj(r.subject, `${p}.subject`, SUBJECT_KEYS);
    if (sub) {
      oneOf(sub.type, `${p}.subject.type`, ['group', 'tag']);
      if (sub.type === 'group') {
        if (typeof sub.id !== 'string' || !known.has(sub.id))
          err('unknownGroup', `${p}.subject.id`);
      } else slug(sub.id, `${p}.subject.id`);
    }
    oneOf(r.per, `${p}.per`, ['day', 'week']);
    const bounds = r.per === 'day' ? B.count.day : B.count.week;
    const bound = (v: unknown, k: 'min' | 'max') =>
      v === undefined ? undefined : stepped(num(v, `${p}.${k}`, bounds), `${p}.${k}`, 1);
    const lo = bound(r.min, 'min');
    const hi = bound(r.max, 'max');
    if (r.min === undefined && r.max === undefined) err('ruleNoBound', p);
    else if (lo !== undefined && hi !== undefined && lo > hi) err('minAboveMax', p);
  };

  const rule = (v: unknown, p: string, ids: Set<string>, known: Set<string>) => {
    const r = obj(v, p);
    if (!r) return;
    onlyKeys(r, p, r.kind === 'note' ? NOTE_RULE_KEYS : COUNT_RULE_KEYS);
    oneOf(r.kind, `${p}.kind`, ['count', 'note']);
    slug(r.id, `${p}.id`);
    unique(r.id, `${p}.id`, ids);
    text(r.text, `${p}.text`, B.text.rule, true);
    if (r.kind === 'count') countRule(r, p, known);
  };

  const c = obj(content, '', ROOT_KEYS);
  if (!c) return { ok: false, errors, warnings };

  if (c.tolerance !== undefined) {
    const tol = obj(c.tolerance, 'tolerance', ['pct']);
    if (tol) num(tol.pct, 'tolerance.pct', B.tolerancePct);
  }
  optText(c.notes, 'notes', B.text.notes, true);

  const groupIds = new Set<string>();
  list(c.groups, 'groups', B.maxGroups).forEach((g, i) => {
    group(g, `groups[${String(i)}]`, groupIds);
  });

  const taken = new Set<string>();
  list(c.slots, 'slots', B.maxSlots).forEach((s, i) => {
    slot(s, `slots[${String(i)}]`, groupIds, taken);
  });

  const daily = obj(c.daily, 'daily', ['rest', 'training']);
  if (daily) {
    for (const d of ['rest', 'training'] as const) {
      if (d === 'training' && daily[d] === undefined) continue;
      const m = targets(daily[d], `daily.${d}`, B.daily);
      const k = m?.kcal;
      if (isObj(k) && fin(k.min) && k.min >= B.daily.kcal.min && k.min < B.lowDailyKcal)
        warnings.push({
          code: 'lowDailyEnergy',
          path: `daily.${d}.kcal`,
          params: { min: B.lowDailyKcal },
        });
    }
  }

  const ruleIds = new Set<string>();
  list(c.rules, 'rules', B.maxRules).forEach((r, i) => {
    rule(r, `rules[${String(i)}]`, ruleIds, groupIds);
  });

  return { ok: errors.length === 0, errors, warnings };
}
