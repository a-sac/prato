import type { Issue } from '../result';
import { PLAN_BOUNDS as B } from './bounds';
import {
  DAY_TYPES,
  MACRO_KEYS,
  SLOT_ORDER,
  type CountRule,
  type ExchangeGroup,
  type MacroTargets,
  type PlanRulesContent,
  type Rule,
  type Slot,
  type Target,
} from './types';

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
const SOURCES: readonly string[] = ['dietitian', 'derived', 'estimated'];
const REVIEW: readonly string[] = ['pending', 'confirmedByDietitian'];

/**
 * Bounds-checks every number, string and reference in a plan. Reports all issues in document
 * order. Issues carry only codes, paths and numeric params, never plan text.
 */
export function validatePlanRules(content: PlanRulesContent): ValidationResult {
  const errors: Issue<PlanIssueCode>[] = [];
  const warnings: Issue<PlanWarningCode>[] = [];
  const err = (code: PlanIssueCode, path: string, params?: Record<string, number>) => {
    errors.push(params ? { code, path, params } : { code, path });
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
  const text = (v: unknown, p: string, max: number, required: boolean) => {
    if (typeof v !== 'string') err('badShape', p);
    else if (required && v.trim() === '') err('blank', p);
    else if (v.length > max) err('tooLong', p, { max });
  };
  const optText = (v: unknown, p: string, max: number) => {
    if (v !== undefined) text(v, p, max, false);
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

  const target = (t: Target, p: string, r: Range) => {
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
    m: MacroTargets,
    p: string,
    bounds: Record<(typeof MACRO_KEYS)[number], Range>,
  ) => {
    for (const k of MACRO_KEYS) {
      const t = m[k];
      if (t) target(t, `${p}.${k}`, bounds[k]);
    }
    const mid = (t: Target | undefined) =>
      t && Number.isFinite(t.min) && Number.isFinite(t.max) ? (t.min + t.max) / 2 : undefined;
    const [kcal, pr, cb, fat] = [m.kcal, m.proteinG, m.carbsG, m.fatG].map(mid);
    if (kcal === undefined || pr === undefined || cb === undefined || fat === undefined) return;
    const atwater = 4 * pr + 4 * cb + 9 * fat + 2 * (mid(m.fibreG) ?? 0);
    if (Math.abs(atwater - kcal) / kcal > B.macroEnergyMismatch)
      warnings.push({ code: 'macroEnergyMismatch', path: p });
  };

  const group = (g: ExchangeGroup, p: string, ids: Set<string>) => {
    slug(g.id, `${p}.id`);
    if (ids.has(g.id)) err('duplicateId', `${p}.id`);
    ids.add(g.id);
    text(g.name, `${p}.name`, B.text.name, true);
    if (g.equivalents.length === 0) err('emptyGroup', `${p}.equivalents`);
    const foods = new Set<string>();
    cap(g.equivalents, `${p}.equivalents`, B.maxEquivalents).forEach((e, j) => {
      const q = `${p}.equivalents[${String(j)}]`;
      text(e.food, `${q}.food`, B.text.name, true);
      const key = typeof e.food === 'string' ? e.food.trim().toLowerCase() : '';
      if (key !== '' && foods.has(key)) err('duplicateFood', `${q}.food`);
      foods.add(key);
      num(e.grams, `${q}.grams`, B.grams, true);
      optText(e.measure, `${q}.measure`, B.text.name);
      optText(e.foodId, `${q}.foodId`, B.text.name);
    });
  };

  const slot = (s: Slot, p: string, known: Set<string>, taken: Set<string>) => {
    oneOf(s.kind, `${p}.kind`, SLOT_ORDER);
    if (s.dayTypes.length === 0) err('emptyDayTypes', `${p}.dayTypes`);
    let clash = false;
    for (const [j, d] of s.dayTypes.entries()) {
      oneOf(d, `${p}.dayTypes[${String(j)}]`, DAY_TYPES);
      const key = `${s.kind}:${d}`;
      if (taken.has(key)) clash = true;
      taken.add(key);
    }
    if (clash) err('slotClash', p);
    const used = new Set<string>();
    cap(s.exchanges, `${p}.exchanges`, B.maxExchanges).forEach((x, j) => {
      const q = `${p}.exchanges[${String(j)}]`;
      if (!known.has(x.groupId)) err('unknownGroup', `${q}.groupId`);
      else if (used.has(x.groupId)) err('duplicateId', `${q}.groupId`);
      used.add(x.groupId);
      stepped(num(x.portions, `${q}.portions`, B.portions, true), `${q}.portions`, B.portions.step);
    });
    if (s.targets) targets(s.targets, `${p}.targets`, B.slot);
    optText(s.notes, `${p}.notes`, B.text.notes);
  };

  const countRule = (r: CountRule, p: string, known: Set<string>) => {
    oneOf(r.subject.type, `${p}.subject.type`, ['group', 'tag']);
    if (r.subject.type === 'group') {
      if (!known.has(r.subject.id)) err('unknownGroup', `${p}.subject.id`);
    } else slug(r.subject.id, `${p}.subject.id`);
    oneOf(r.per, `${p}.per`, ['day', 'week']);
    const bounds = r.per === 'day' ? B.count.day : B.count.week;
    const bound = (v: number | undefined, k: 'min' | 'max') =>
      v === undefined ? undefined : stepped(num(v, `${p}.${k}`, bounds), `${p}.${k}`, 1);
    const lo = bound(r.min, 'min');
    const hi = bound(r.max, 'max');
    if (r.min === undefined && r.max === undefined) err('ruleNoBound', p);
    else if (lo !== undefined && hi !== undefined && lo > hi) err('minAboveMax', p);
  };

  const rule = (r: Rule, p: string, ids: Set<string>, known: Set<string>) => {
    oneOf(r.kind, `${p}.kind`, ['count', 'note']);
    slug(r.id, `${p}.id`);
    if (ids.has(r.id)) err('duplicateId', `${p}.id`);
    ids.add(r.id);
    text(r.text, `${p}.text`, B.text.rule, true);
    if (r.kind === 'count') countRule(r, p, known);
  };

  if (content.tolerance) num(content.tolerance.pct, 'tolerance.pct', B.tolerancePct);
  optText(content.notes, 'notes', B.text.notes);

  const groupIds = new Set<string>();
  cap(content.groups, 'groups', B.maxGroups).forEach((g, i) => {
    group(g, `groups[${String(i)}]`, groupIds);
  });

  const taken = new Set<string>();
  cap(content.slots, 'slots', B.maxSlots).forEach((s, i) => {
    slot(s, `slots[${String(i)}]`, groupIds, taken);
  });

  for (const d of ['rest', 'training'] as const) {
    const m = content.daily[d];
    if (!m) continue;
    targets(m, `daily.${d}`, B.daily);
    const k = m.kcal;
    if (k && Number.isFinite(k.min) && k.min >= B.daily.kcal.min && k.min < B.lowDailyKcal)
      warnings.push({
        code: 'lowDailyEnergy',
        path: `daily.${d}.kcal`,
        params: { min: B.lowDailyKcal },
      });
  }

  const ruleIds = new Set<string>();
  cap(content.rules, 'rules', B.maxRules).forEach((r, i) => {
    rule(r, `rules[${String(i)}]`, ruleIds, groupIds);
  });

  return { ok: errors.length === 0, errors, warnings };
}
