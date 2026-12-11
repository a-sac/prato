/**
 * Plan import mapping (spec 022a, ADR-037). Claude transcribes a dietitian's plan into a
 * `PlanDraftInput`; the server labels every target. Values the plan prints are `dietitian`
 * (`confirmedByDietitian`, no method). A value the plan does not print can only arrive explicitly
 * marked `estimated: true`, and is stored as `estimated` (`pending`, method `IMPORT_ESTIMATE_METHOD`).
 * The input cannot carry labels, `derived` targets, `foodId`, status, version or ids. Pure; every
 * number is copied unchanged.
 */
import type {
  CountRule,
  Equivalent,
  ExchangeGroup,
  MacroKey,
  MacroTargets,
  NoteRule,
  PlanRulesContent,
  Slot,
  SlotExchange,
  SlotKind,
  DayType,
  Target,
} from './types';
import { MACRO_KEYS } from './types';

/** `method` of a target Claude marked as not printed in the plan (origin: Claude import). */
export const IMPORT_ESTIMATE_METHOD = 'claude-import';

/** A target as transcribed: a range (point value: `min === max`), optionally marked estimated. */
export interface DraftTarget {
  readonly min: number;
  readonly max: number;
  /** `true` only for a value the plan does not print (ADR-037). */
  readonly estimated?: boolean;
}

export type DraftMacroTargets = Readonly<Partial<Record<MacroKey, DraftTarget>>>;

export type DraftEquivalent = Omit<Equivalent, 'foodId'>;

export interface DraftGroup extends Omit<ExchangeGroup, 'equivalents'> {
  readonly equivalents: readonly DraftEquivalent[];
}

export interface DraftSlot {
  readonly kind: SlotKind;
  readonly dayTypes: readonly DayType[];
  readonly exchanges: readonly SlotExchange[];
  readonly targets?: DraftMacroTargets;
  readonly notes?: string;
}

export type DraftRule = CountRule | NoteRule;

/** 020's content without labels or `foodId`: exactly what MCP input may express. */
export interface PlanDraftInput {
  readonly groups: readonly DraftGroup[];
  readonly slots: readonly DraftSlot[];
  readonly daily: { readonly rest: DraftMacroTargets; readonly training?: DraftMacroTargets };
  readonly rules: readonly DraftRule[];
  readonly tolerance?: { readonly pct: number };
  readonly notes?: string;
}

/**
 * 022a's labelling (ADR-037): an unmarked target is `dietitian`/`confirmedByDietitian` with no
 * method; one marked `estimated: true` is `estimated`/`pending` with `method`. Never `derived`.
 */
export function labelTarget(t: DraftTarget, method: string): Target {
  return t.estimated === true
    ? { min: t.min, max: t.max, source: 'estimated', reviewStatus: 'pending', method }
    : { min: t.min, max: t.max, source: 'dietitian', reviewStatus: 'confirmedByDietitian' };
}

function macros(m: DraftMacroTargets): MacroTargets {
  const out: Partial<Record<MacroKey, Target>> = {};
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (t !== undefined) out[k] = labelTarget(t, IMPORT_ESTIMATE_METHOD);
  }
  return out;
}

export const opt = <K extends string, V>(k: K, v: V | undefined): Partial<Record<K, V>> =>
  v === undefined ? {} : ({ [k]: v } as Record<K, V>);

/** A fresh copy of a rule with only its known keys. */
export function copyRule(r: DraftRule): DraftRule {
  if (r.kind === 'note') return { kind: 'note', id: r.id, text: r.text };
  return {
    kind: 'count',
    id: r.id,
    subject: { type: r.subject.type, id: r.subject.id },
    per: r.per,
    ...opt('min', r.min),
    ...opt('max', r.max),
    text: r.text,
  };
}

/** Labels every target and copies everything else into fresh 020 content; the input is untouched. */
export function fromDraftInput(input: PlanDraftInput): PlanRulesContent {
  return {
    groups: input.groups.map((g) => ({
      id: g.id,
      name: g.name,
      equivalents: g.equivalents.map((e) => ({
        food: e.food,
        grams: e.grams,
        ...opt('measure', e.measure),
      })),
    })),
    slots: input.slots.map((s): Slot => ({
      kind: s.kind,
      dayTypes: [...s.dayTypes],
      exchanges: s.exchanges.map((x) => ({ groupId: x.groupId, portions: x.portions })),
      ...opt('targets', s.targets && macros(s.targets)),
      ...opt('notes', s.notes),
    })),
    daily: {
      rest: macros(input.daily.rest),
      ...opt('training', input.daily.training && macros(input.daily.training)),
    },
    rules: input.rules.map(copyRule),
    ...opt('tolerance', input.tolerance && { pct: input.tolerance.pct }),
    ...opt('notes', input.notes),
  };
}

/**
 * Labels stripped: a target that is not `dietitian` (`estimated` or `derived`) gets
 * `estimated: true`, so re-saving it can never relabel it as printed by the dietitian (ADR-077).
 */
export function toDraftMacros(m: MacroTargets): DraftMacroTargets {
  const out: Partial<Record<MacroKey, DraftTarget>> = {};
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (t !== undefined)
      out[k] =
        t.source === 'dietitian'
          ? { min: t.min, max: t.max }
          : { min: t.min, max: t.max, estimated: true };
  }
  return out;
}

/**
 * The inverse of `fromDraftInput`: 020 content as `PlanDraftInput` (no labels, no `foodId`), what
 * `plan_rules get detail=full` returns so Claude can edit it and `save_draft` it unchanged.
 */
export function toDraftInput(c: PlanRulesContent): PlanDraftInput {
  return {
    groups: c.groups.map((g) => ({
      id: g.id,
      name: g.name,
      equivalents: g.equivalents.map((e) => ({
        food: e.food,
        grams: e.grams,
        ...opt('measure', e.measure),
      })),
    })),
    slots: c.slots.map((s): DraftSlot => ({
      kind: s.kind,
      dayTypes: [...s.dayTypes],
      exchanges: s.exchanges.map((x) => ({ groupId: x.groupId, portions: x.portions })),
      ...opt('targets', s.targets && toDraftMacros(s.targets)),
      ...opt('notes', s.notes),
    })),
    daily: {
      rest: toDraftMacros(c.daily.rest),
      ...opt('training', c.daily.training && toDraftMacros(c.daily.training)),
    },
    rules: c.rules.map(copyRule),
    ...opt('tolerance', c.tolerance && { pct: c.tolerance.pct }),
    ...opt('notes', c.notes),
  };
}
