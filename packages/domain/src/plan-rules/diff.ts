/**
 * What a draft changes compared with the plan in force (spec 023). Pure and total over valid
 * content; the client renders it, so there is no diff route.
 *
 * Items match by key: slots by `kind` + sorted `dayTypes`, groups and rules by `id`, daily targets
 * by day type × macro. A key that occurs twice (invalid content only) gets a `#n` suffix so no
 * item is dropped. Order: present items in `next` order (slots in `SLOT_ORDER`), removed ones last.
 *
 * Training days fall back to rest-day targets as a whole block (`dailyTargetsFor`). When only one
 * side stores `daily.training`, its training row is compared with the other side's effective
 * (inherited) targets, so adding or dropping the block is never a silent change.
 */
import { dailyTargetsFor, effectiveTolerance } from './tolerance';
import {
  MACRO_KEYS,
  SLOT_ORDER,
  type DayType,
  type ExchangeGroup,
  type MacroKey,
  type PlanRulesContent,
  type Rule,
  type Slot,
  type Target,
} from './types';

/** A changed leaf value. `null` means absent on that side. */
export type FieldValue =
  | number
  | string
  | Target
  | { readonly grams: number; readonly measure: string | null }
  | { readonly type: 'group' | 'tag'; readonly id: string }
  | null;

/**
 * One changed leaf: `exchange:<groupId>`, `target:<macro>` or `notes` (slot); `name` or
 * `equivalent:<food>` (group); `text`, `min`, `max`, `per` or `subject` (rule); `target` (daily).
 */
export interface FieldChange {
  readonly field: string;
  readonly before: FieldValue;
  readonly after: FieldValue;
}

export type ItemDiff<T> =
  | { readonly kind: 'added'; readonly key: string; readonly after: T }
  | { readonly kind: 'removed'; readonly key: string; readonly before: T }
  | {
      readonly kind: 'changed';
      readonly key: string;
      readonly before: T;
      readonly after: T;
      readonly fields: readonly FieldChange[];
    };

export type DailyDiff = ItemDiff<Target> & { readonly dayType: DayType; readonly macro: MacroKey };

export interface ScalarChange<T> {
  readonly before: T | null;
  readonly after: T | null;
}

export interface PlanDiff {
  readonly slots: readonly ItemDiff<Slot>[];
  readonly groups: readonly ItemDiff<ExchangeGroup>[];
  readonly rules: readonly ItemDiff<Rule>[];
  readonly daily: readonly DailyDiff[];
  /** Effective tolerance pct (the default when unset); `null` when unchanged. */
  readonly tolerance: ScalarChange<number> | null;
  readonly notes: ScalarChange<string> | null;
  readonly unchanged: {
    readonly slots: number;
    readonly groups: number;
    readonly rules: number;
    readonly daily: number;
  };
}

/** The match key of a slot: its kind and sorted day types, e.g. `lunch:rest+training`. */
export function slotKey(s: Slot): string {
  return `${s.kind}:${[...s.dayTypes].sort().join('+')}`;
}

function sameTarget(a: Target | undefined, b: Target | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    a.min === b.min &&
    a.max === b.max &&
    a.source === b.source &&
    a.reviewStatus === b.reviewStatus &&
    a.method === b.method
  );
}

const sameValue = (a: FieldValue, b: FieldValue): boolean =>
  a === null || b === null || typeof a !== 'object' || typeof b !== 'object'
    ? a === b
    : JSON.stringify(a) === JSON.stringify(b);

/** Pushes a field change when `before` and `after` differ. */
function field(out: FieldChange[], name: string, before: FieldValue, after: FieldValue) {
  if (!sameValue(before, after)) out.push({ field: name, before, after });
}

/** Keys in `order`, each other value of `extra` appended once. */
const union = (order: readonly string[], extra: readonly string[]) => [
  ...new Set([...order, ...extra]),
];

function slotFields(a: Slot, b: Slot): FieldChange[] {
  const out: FieldChange[] = [];
  const portions = (s: Slot, id: string) => s.exchanges.find((x) => x.groupId === id)?.portions;
  const ids = union(
    b.exchanges.map((x) => x.groupId),
    a.exchanges.map((x) => x.groupId),
  );
  for (const id of ids)
    field(out, `exchange:${id}`, portions(a, id) ?? null, portions(b, id) ?? null);
  for (const k of MACRO_KEYS) {
    const [ta, tb] = [a.targets?.[k], b.targets?.[k]];
    if (!sameTarget(ta, tb))
      out.push({ field: `target:${k}`, before: ta ?? null, after: tb ?? null });
  }
  field(out, 'notes', a.notes ?? null, b.notes ?? null);
  return out;
}

function groupFields(a: ExchangeGroup, b: ExchangeGroup): FieldChange[] {
  const out: FieldChange[] = [];
  field(out, 'name', a.name, b.name);
  const eq = (g: ExchangeGroup, food: string) => {
    const e = g.equivalents.find((x) => x.food === food);
    return e ? { grams: e.grams, measure: e.measure ?? null } : null;
  };
  const foods = union(
    b.equivalents.map((e) => e.food),
    a.equivalents.map((e) => e.food),
  );
  for (const food of foods) field(out, `equivalent:${food}`, eq(a, food), eq(b, food));
  return out;
}

function ruleFields(a: Rule, b: Rule): FieldChange[] {
  const out: FieldChange[] = [];
  const count = (r: Rule) => (r.kind === 'count' ? r : undefined);
  const [ca, cb] = [count(a), count(b)];
  field(out, 'text', a.text, b.text);
  field(out, 'min', ca?.min ?? null, cb?.min ?? null);
  field(out, 'max', ca?.max ?? null, cb?.max ?? null);
  field(out, 'per', ca?.per ?? null, cb?.per ?? null);
  const subject = (c: typeof ca) => (c ? { type: c.subject.type, id: c.subject.id } : null);
  field(out, 'subject', subject(ca), subject(cb));
  return out;
}

/** Keys with a `#n` suffix on repeats (only invalid content repeats a key). */
function keyed<T>(list: readonly T[], keyOf: (t: T) => string): [string, T][] {
  const seen = new Map<string, number>();
  return list.map((t) => {
    const k = keyOf(t);
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return [n === 1 ? k : `${k}#${String(n)}`, t];
  });
}

function section<T>(
  base: readonly T[],
  next: readonly T[],
  keyOf: (t: T) => string,
  fieldsOf: (a: T, b: T) => FieldChange[],
): { items: ItemDiff<T>[]; unchanged: number } {
  const before = new Map(keyed(base, keyOf));
  const after = keyed(next, keyOf);
  const present = new Set(after.map(([k]) => k));
  const items: ItemDiff<T>[] = [];
  let unchanged = 0;
  for (const [key, b] of after) {
    const a = before.get(key);
    if (a === undefined) {
      items.push({ kind: 'added', key, after: b });
      continue;
    }
    const fields = fieldsOf(a, b);
    if (fields.length === 0) unchanged++;
    else items.push({ kind: 'changed', key, before: a, after: b, fields });
  }
  for (const [key, a] of before)
    if (!present.has(key)) items.push({ kind: 'removed', key, before: a });
  return { items, unchanged };
}

/** Slots in `SLOT_ORDER`, stable within a kind. */
const bySlotOrder = (slots: readonly Slot[]) =>
  slots
    .map((s, i) => ({ s, i }))
    .sort((x, y) => SLOT_ORDER.indexOf(x.s.kind) - SLOT_ORDER.indexOf(y.s.kind) || x.i - y.i)
    .map(({ s }) => s);

const DAILY_ORDER: readonly DayType[] = ['rest', 'training'];

function daily(
  base: PlanRulesContent | null,
  next: PlanRulesContent,
): { items: DailyDiff[]; unchanged: number } {
  const items: DailyDiff[] = [];
  const removed: DailyDiff[] = [];
  let unchanged = 0;
  const blockToggled =
    base !== null && (base.daily.training === undefined) !== (next.daily.training === undefined);
  const row = (c: PlanRulesContent, dayType: DayType) =>
    blockToggled ? dailyTargetsFor(c, dayType) : c.daily[dayType];
  for (const dayType of DAILY_ORDER)
    for (const macro of MACRO_KEYS) {
      const a = base ? row(base, dayType)?.[macro] : undefined;
      const b = row(next, dayType)?.[macro];
      const key = `${dayType}.${macro}`;
      const at = { key, dayType, macro };
      if (a === undefined) {
        if (b !== undefined) items.push({ kind: 'added', after: b, ...at });
      } else if (b === undefined) removed.push({ kind: 'removed', before: a, ...at });
      else if (sameTarget(a, b)) unchanged++;
      else
        items.push({
          kind: 'changed',
          before: a,
          after: b,
          fields: [{ field: 'target', before: a, after: b }],
          ...at,
        });
    }
  return { items: [...items, ...removed], unchanged };
}

/** What `next` changes compared with `base`; with `base = null` everything is `added`. */
export function diffPlanRules(base: PlanRulesContent | null, next: PlanRulesContent): PlanDiff {
  const slots = section(
    bySlotOrder(base?.slots ?? []),
    bySlotOrder(next.slots),
    slotKey,
    slotFields,
  );
  const groups = section(base?.groups ?? [], next.groups, (g) => g.id, groupFields);
  const rules = section(base?.rules ?? [], next.rules, (r) => r.id, ruleFields);
  const d = daily(base, next);
  const tolBefore = base ? effectiveTolerance(base) : null;
  const tolAfter = effectiveTolerance(next);
  const notesBefore = base?.notes ?? null;
  const notesAfter = next.notes ?? null;
  return {
    slots: slots.items,
    groups: groups.items,
    rules: rules.items,
    daily: d.items,
    tolerance: tolBefore === tolAfter ? null : { before: tolBefore, after: tolAfter },
    notes: notesBefore === notesAfter ? null : { before: notesBefore, after: notesAfter },
    unchanged: {
      slots: slots.unchanged,
      groups: groups.unchanged,
      rules: rules.unchanged,
      daily: d.unchanged,
    },
  };
}

/** Whether the diff has anything to show. */
export function hasChanges(d: PlanDiff): boolean {
  return (
    d.slots.length + d.groups.length + d.rules.length + d.daily.length > 0 ||
    d.tolerance !== null ||
    d.notes !== null
  );
}
