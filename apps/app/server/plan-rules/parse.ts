/**
 * Strict boundary parse of a plan draft from MCP (spec 022 AC3, ADR-037). Accepts exactly
 * `PLAN_DRAFT_SHAPE`: unknown keys, wrong types, non-arrays and non-finite numbers are `badShape`
 * issues at 020-syntax paths. Types only: bounds, references and text rules are 020's
 * `validatePlanRules`, run after `fromDraftInput`. Issues carry code and path only, never plan
 * text or the names of unknown keys.
 */
import {
  DAY_TYPES,
  normaliseLineBreaks,
  SLOT_ORDER,
  type Issue,
  type PlanDraftInput,
} from '@prato/domain';
import * as z from 'zod';

export const MAX_PARSE_ISSUES = 25;

export type ParseResult =
  | { readonly ok: true; readonly value: PlanDraftInput }
  | {
      readonly ok: false;
      readonly error: 'invalid';
      readonly issues: readonly Issue<'badShape'>[];
      /** Issues beyond `MAX_PARSE_ISSUES`, when any. */
      readonly more?: number;
    };

// z.number() rejects NaN and ±Infinity.
const num = z.number();
const notes = z.string().transform(normaliseLineBreaks);
const target = z.strictObject({ min: num, max: num, estimated: z.boolean().optional() });
const macros = z.strictObject({
  kcal: target.optional(),
  proteinG: target.optional(),
  carbsG: target.optional(),
  fatG: target.optional(),
  fibreG: target.optional(),
});
const group = z.strictObject({
  id: z.string(),
  name: z.string(),
  equivalents: z.array(
    z.strictObject({ food: z.string(), grams: num, measure: z.string().optional() }),
  ),
});
const slot = z.strictObject({
  kind: z.enum(SLOT_ORDER),
  dayTypes: z.array(z.enum(DAY_TYPES)),
  exchanges: z.array(z.strictObject({ groupId: z.string(), portions: num })),
  targets: macros.optional(),
  notes: notes.optional(),
});
const rule = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('count'),
    id: z.string(),
    subject: z.strictObject({ type: z.enum(['group', 'tag']), id: z.string() }),
    per: z.enum(['day', 'week']),
    min: num.optional(),
    max: num.optional(),
    text: z.string(),
  }),
  z.strictObject({ kind: z.literal('note'), id: z.string(), text: z.string() }),
]);
const draft = z.strictObject({
  groups: z.array(group),
  slots: z.array(slot),
  daily: z.strictObject({ rest: macros, training: macros.optional() }),
  rules: z.array(rule),
  tolerance: z.strictObject({ pct: num }).optional(),
  notes: notes.optional(),
});

/** `['slots', 1, 'exchanges', 0, 'portions']` → `slots[1].exchanges[0].portions`; root is `''`. */
function pathOf(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, k) => {
    if (typeof k === 'number') return `${acc}[${String(k)}]`;
    return acc === '' ? String(k) : `${acc}.${String(k)}`;
  }, '');
}

/** Parses untrusted JSON into a `PlanDraftInput`, or up to 25 `badShape` issues plus `more`. */
export function parsePlanDraft(raw: unknown): ParseResult {
  const r = draft.safeParse(raw);
  if (r.success) return { ok: true, value: r.data as PlanDraftInput };
  // `unrecognized_keys` sits at the object's path; the key names are never echoed.
  const paths = [...new Set(r.error.issues.map((i) => pathOf(i.path)))];
  const issues = paths
    .slice(0, MAX_PARSE_ISSUES)
    .map((path) => ({ code: 'badShape' as const, path }));
  const more = paths.length - issues.length;
  return { ok: false, error: 'invalid', issues, ...(more > 0 ? { more } : {}) };
}
