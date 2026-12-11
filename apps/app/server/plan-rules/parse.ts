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
  type PlanEdit,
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
const daily = z.strictObject({ rest: macros, training: macros.optional() });
const draft = z.strictObject({
  groups: z.array(group),
  slots: z.array(slot),
  daily,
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

type Parsed<T> =
  { readonly ok: true; readonly value: T } | Extract<ParseResult, { readonly ok: false }>;

/** Up to 25 `badShape` issues (one per path) plus `more`; never key names or values. */
function failure(error: z.ZodError): Extract<ParseResult, { readonly ok: false }> {
  // `unrecognized_keys` sits at the object's path; the key names are never echoed.
  const paths = [...new Set(error.issues.map((i) => pathOf(i.path)))];
  const issues = paths
    .slice(0, MAX_PARSE_ISSUES)
    .map((path) => ({ code: 'badShape' as const, path }));
  const more = paths.length - issues.length;
  return { ok: false, error: 'invalid', issues, ...(more > 0 ? { more } : {}) };
}

function parseWith<T>(schema: z.ZodType, raw: unknown): Parsed<T> {
  const r = schema.safeParse(raw);
  return r.success ? { ok: true, value: r.data as T } : failure(r.error);
}

/** Parses untrusted JSON into a `PlanDraftInput`, or up to 25 `badShape` issues plus `more`. */
export function parsePlanDraft(raw: unknown): ParseResult {
  return parseWith<PlanDraftInput>(draft, raw);
}

/** The CAS token of an open draft (spec 023): its version and `rev` (`updatedAt`, ISO with ms). */
export interface DraftRef {
  readonly version: number;
  readonly rev: string;
}

export interface PlanEditRequest {
  /** The open draft the edit was made against; `null` when the caller saw none. */
  readonly expect: DraftRef | null;
  readonly edit: PlanEdit;
}

export interface ActivateRequest extends DraftRef {
  readonly effectiveFrom?: string;
}

const index = z.number().int().nullable();
const draftRef = { version: z.number().int(), rev: z.string() };
const planEdit = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('slot'), index, item: slot.nullable() }),
  z.strictObject({ kind: z.literal('group'), index, item: group.nullable() }),
  z.strictObject({ kind: z.literal('rule'), index, item: rule.nullable() }),
  z.strictObject({ kind: z.literal('daily'), daily }),
  z.strictObject({
    kind: z.literal('general'),
    tolerancePct: num.nullable(),
    notes: notes.nullable(),
  }),
]);
const editRequest = z.strictObject({
  expect: z.strictObject(draftRef).nullable(),
  edit: planEdit,
});
const activateRequest = z.strictObject({ ...draftRef, effectiveFrom: z.string().optional() });
const discardRequest = z.strictObject(draftRef);

/**
 * Parses the body of `POST /api/me/plan/draft/edits`: exactly `{ expect, edit }`, reusing the
 * draft sub-schemas. Unknown keys (`personId` included) are `badShape`. Bounds are 020's.
 */
export function parsePlanEdit(raw: unknown): Parsed<PlanEditRequest> {
  return parseWith<PlanEditRequest>(editRequest, raw);
}

/** Parses `{ version, rev, effectiveFrom? }` exactly; the date's validity is the domain's. */
export function parseActivate(raw: unknown): Parsed<ActivateRequest> {
  return parseWith<ActivateRequest>(activateRequest, raw);
}

/** Parses `{ version, rev }` exactly. */
export function parseDiscard(raw: unknown): Parsed<DraftRef> {
  return parseWith<DraftRef>(discardRequest, raw);
}
