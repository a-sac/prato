/**
 * One-part plan edits (spec 023, ADR-075). The app edits a plan one slot, group, rule, the daily
 * targets or the general settings at a time; `applyPlanEdit` applies the edit to `base` and
 * validates the whole result with 020. Parts the edit does not name are kept by reference.
 *
 * Labels (ADR-037): in the edited part, a target whose range and estimate flag match the base
 * target at the same position keeps the base object (so a Claude estimate stays `claude-import`).
 * Anything else is labelled like an import: a typed value is the dietitian's unless it is marked
 * as an estimate, which is stored with method `APP_ESTIMATE_METHOD`. No edit creates `derived`.
 * Pure; no person id anywhere.
 */
import type { Result } from '../result';
import {
  copyRule,
  labelTarget,
  opt,
  type DraftGroup,
  type DraftMacroTargets,
  type DraftRule,
  type DraftSlot,
  type DraftTarget,
  type PlanDraftInput,
} from './import';
import {
  MACRO_KEYS,
  type ExchangeGroup,
  type MacroKey,
  type MacroTargets,
  type PlanRulesContent,
  type Rule,
  type Slot,
  type Target,
} from './types';
import { validatePlanRules, type PlanIssueCode } from './validate';

/** `method` of a target the person marked as an estimate in the app editor. */
export const APP_ESTIMATE_METHOD = 'app-entry';

/** The plan an app-created draft starts from: nothing yet, and it validates clean. */
export const EMPTY_PLAN: PlanRulesContent = Object.freeze({
  groups: Object.freeze([]),
  slots: Object.freeze([]),
  daily: Object.freeze({ rest: Object.freeze({}) }),
  rules: Object.freeze([]),
});

export type DraftDaily = PlanDraftInput['daily'];

/** One part of a plan. A `null` index appends; a `null` item removes the item at `index`. */
export type PlanEdit =
  | { readonly kind: 'slot'; readonly index: number | null; readonly item: DraftSlot | null }
  | { readonly kind: 'group'; readonly index: number | null; readonly item: DraftGroup | null }
  | { readonly kind: 'rule'; readonly index: number | null; readonly item: DraftRule | null }
  | { readonly kind: 'daily'; readonly daily: DraftDaily }
  | {
      readonly kind: 'general';
      readonly tolerancePct: number | null;
      readonly notes: string | null;
    };

export type PlanEditError = 'invalid' | 'badIndex';
export type PlanEditResult = Result<PlanRulesContent, PlanEditError, PlanIssueCode>;

const BAD_INDEX: PlanEditResult = { ok: false, error: 'badIndex' };

/** The base target when the typed range and flag are unchanged, else a fresh label. */
function keepOrLabel(t: DraftTarget, prev: Target | undefined): Target {
  if (
    prev?.min === t.min &&
    prev.max === t.max &&
    (prev.source === 'estimated') === (t.estimated === true)
  )
    return prev;
  return labelTarget(t, APP_ESTIMATE_METHOD);
}

function macros(m: DraftMacroTargets, prev: MacroTargets | undefined): MacroTargets {
  const out: Partial<Record<MacroKey, Target>> = {};
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (t !== undefined) out[k] = keepOrLabel(t, prev?.[k]);
  }
  return out;
}

function buildSlot(d: DraftSlot, prev: Slot | undefined): Slot {
  return {
    kind: d.kind,
    dayTypes: [...d.dayTypes],
    exchanges: d.exchanges.map((x) => ({ groupId: x.groupId, portions: x.portions })),
    ...opt('targets', d.targets && macros(d.targets, prev?.targets)),
    ...opt('notes', d.notes),
  };
}

/** An equivalent whose food text is unchanged keeps its catalog `foodId`. */
function buildGroup(d: DraftGroup, prev: ExchangeGroup | undefined): ExchangeGroup {
  return {
    id: d.id,
    name: d.name,
    equivalents: d.equivalents.map((e) => ({
      food: e.food,
      grams: e.grams,
      ...opt('measure', e.measure),
      ...opt('foodId', prev?.equivalents.find((p) => p.food === e.food)?.foodId),
    })),
  };
}

/** `list` with `item` at `index` (append when `null`, remove when `item` is `null`); `null` if out of range. */
function splice<T>(list: readonly T[], index: number | null, item: T | null): readonly T[] | null {
  if (index === null) return item === null ? null : [...list, item];
  if (!Number.isInteger(index) || index < 0 || index >= list.length) return null;
  return item === null
    ? list.filter((_, i) => i !== index)
    : list.map((x, i) => (i === index ? item : x));
}

function apply(base: PlanRulesContent, edit: PlanEdit): PlanRulesContent | null {
  const prev = <T>(list: readonly T[], index: number | null): T | undefined =>
    index === null ? undefined : list[index];
  switch (edit.kind) {
    case 'slot': {
      const item = edit.item && buildSlot(edit.item, prev(base.slots, edit.index));
      const slots = splice(base.slots, edit.index, item);
      return slots && { ...base, slots };
    }
    case 'group': {
      const item = edit.item && buildGroup(edit.item, prev(base.groups, edit.index));
      const groups = splice(base.groups, edit.index, item);
      return groups && { ...base, groups };
    }
    case 'rule': {
      const item: Rule | null = edit.item && copyRule(edit.item);
      const rules = splice(base.rules, edit.index, item);
      return rules && { ...base, rules };
    }
    case 'daily':
      return {
        ...base,
        daily: {
          rest: macros(edit.daily.rest, base.daily.rest),
          ...opt(
            'training',
            edit.daily.training && macros(edit.daily.training, base.daily.training),
          ),
        },
      };
    case 'general': {
      const { groups, slots, daily, rules, tolerance } = base;
      const pct = edit.tolerancePct;
      return {
        groups,
        slots,
        daily,
        rules,
        ...(pct === null ? {} : { tolerance: tolerance?.pct === pct ? tolerance : { pct } }),
        ...(edit.notes === null ? {} : { notes: edit.notes }),
      };
    }
  }
}

/**
 * Applies one edit to `base` (never mutated). `badIndex` for an index out of range (or `null`
 * index with `null` item); `invalid` with 020's issues, at content paths, when the result does not
 * validate. Issues carry only code, path and numeric params.
 */
export function applyPlanEdit(base: PlanRulesContent, edit: PlanEdit): PlanEditResult {
  const next = apply(base, edit);
  if (next === null) return BAD_INDEX;
  const v = validatePlanRules(next);
  return v.ok ? { ok: true, value: next } : { ok: false, error: 'invalid', issues: v.errors };
}

/** Only `estimated` targets are marked; `dietitian` and `derived` show as typed values. */
function draftMacros(m: MacroTargets): DraftMacroTargets {
  const out: Partial<Record<MacroKey, DraftTarget>> = {};
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (t !== undefined)
      out[k] =
        t.source === 'estimated'
          ? { min: t.min, max: t.max, estimated: true }
          : { min: t.min, max: t.max };
  }
  return out;
}

/** A slot as the editor shows it; re-applying it unchanged gives the slot back. */
export function toDraftSlot(s: Slot): DraftSlot {
  return {
    kind: s.kind,
    dayTypes: [...s.dayTypes],
    exchanges: s.exchanges.map((x) => ({ groupId: x.groupId, portions: x.portions })),
    ...opt('targets', s.targets && draftMacros(s.targets)),
    ...opt('notes', s.notes),
  };
}

/** A group without catalog `foodId`s (kept on apply while the food text is unchanged). */
export function toDraftGroup(g: ExchangeGroup): DraftGroup {
  return {
    id: g.id,
    name: g.name,
    equivalents: g.equivalents.map((e) => ({
      food: e.food,
      grams: e.grams,
      ...opt('measure', e.measure),
    })),
  };
}

export function toDraftRule(r: Rule): DraftRule {
  return copyRule(r);
}

export function toDraftDaily(d: PlanRulesContent['daily']): DraftDaily {
  return {
    rest: draftMacros(d.rest),
    ...opt('training', d.training && draftMacros(d.training)),
  };
}
