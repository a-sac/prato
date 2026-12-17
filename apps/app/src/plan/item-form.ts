/**
 * Pure form model for the group and rule editors (spec 023g AC24). Text fields hold what the
 * person typed; `build*` turns them into the `PlanEdit` item, or says which field is not a number.
 * Bounds and cross-field rules stay with the domain (`applyPlanEdit`).
 */
import { toDraftGroup, toDraftRule } from '@prato/domain';
import type { DraftGroup, DraftRule, ExchangeGroup, Rule } from '@prato/domain';
import { parseNumber } from './editor-form';

/* ---------- ids ---------- */

/** A slug from a name: lower-case ASCII letters, digits and hyphens, at most 40 characters. */
export function slugify(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return s === '' ? 'grupo' : s;
}

/** A slug of `name` that no id in `taken` has; a numeric suffix keeps it within 40 characters. */
export function uniqueSlug(name: string, taken: readonly string[]): string {
  const base = slugify(name);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `-${String(n)}`;
    const id = `${base.slice(0, 40 - suffix.length).replace(/-+$/, '')}${suffix}`;
    if (!taken.includes(id)) return id;
  }
}

/** The first unused `rN`. */
export function nextRuleId(rules: readonly Rule[]): string {
  const taken = new Set(rules.map((r) => r.id));
  for (let n = 1; ; n++) if (!taken.has(`r${String(n)}`)) return `r${String(n)}`;
}

/* ---------- group ---------- */

export interface EquivalentRow {
  /** Stable React key; not part of the content. */
  key: number;
  food: string;
  grams: string;
  measure: string;
}
export interface GroupForm {
  name: string;
  rows: EquivalentRow[];
  nextKey: number;
}

const plain = (n: number): string => String(n).replace('.', ',');

export const emptyRow = (key: number): EquivalentRow => ({ key, food: '', grams: '', measure: '' });

export function newGroupForm(): GroupForm {
  return { name: '', rows: [emptyRow(0)], nextKey: 1 };
}

export function toGroupForm(group: ExchangeGroup): GroupForm {
  const d = toDraftGroup(group);
  return {
    name: d.name,
    rows: d.equivalents.map((e, i) => ({
      key: i,
      food: e.food,
      grams: plain(e.grams),
      measure: e.measure ?? '',
    })),
    nextKey: d.equivalents.length,
  };
}

/** `name`, `rows.<i>.food|grams|measure` (row position) or `rows` (the list as a whole). */
export type GroupFieldKey = 'name' | 'rows' | `rows.${number}.${'food' | 'grams' | 'measure'}`;

/** The field key of one cell of an equivalent row. */
export const rowKey = (i: number, cell: 'food' | 'grams' | 'measure'): GroupFieldKey =>
  `rows.${String(i)}.${cell}` as GroupFieldKey;

export interface BuiltGroup {
  group: DraftGroup;
  notNumbers: GroupFieldKey[];
}

/** `id` is kept for an existing group; a new one gets a unique slug from its name. */
export function buildGroup(form: GroupForm, id: string): BuiltGroup {
  const notNumbers: GroupFieldKey[] = [];
  const equivalents = form.rows.map((r, i) => {
    const grams = parseNumber(r.grams);
    if (grams === null) notNumbers.push(rowKey(i, 'grams'));
    const measure = r.measure.trim();
    return {
      food: r.food,
      // A missing or unreadable number goes to the domain as NaN, which it reports as notFinite.
      grams: typeof grams === 'number' ? grams : Number.NaN,
      ...(measure === '' ? {} : { measure: r.measure }),
    };
  });
  return { group: { id, name: form.name, equivalents }, notNumbers };
}

/** The field of the edited group for an issue path (`groups[i]…`); `null` outside it. */
export function groupFieldFor(path: string, index: number): GroupFieldKey | null {
  // The list cap (`tooMany`) sits on the list itself; show it on the name field.
  if (path === 'groups') return 'name';
  const m = /^groups\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (m?.[1] === undefined || Number(m[1]) !== index) return null;
  const rest = m[2];
  if (rest === 'name' || rest === 'id') return 'name';
  if (rest === 'equivalents') return 'rows';
  const e = /^equivalents\[(\d+)\]\.(food|grams|measure)$/.exec(rest ?? '');
  return e ? (`rows.${e[1] ?? ''}.${e[2] ?? ''}` as GroupFieldKey) : null;
}

/* ---------- rule ---------- */

export interface RuleForm {
  kind: 'count' | 'note';
  subjectType: 'group' | 'tag';
  subjectId: string;
  per: 'day' | 'week';
  min: string;
  max: string;
  text: string;
}

export function newRuleForm(firstGroupId: string): RuleForm {
  return {
    kind: 'count',
    subjectType: 'group',
    subjectId: firstGroupId,
    per: 'day',
    min: '',
    max: '',
    text: '',
  };
}

export function toRuleForm(rule: Rule): RuleForm {
  const d = toDraftRule(rule);
  if (d.kind === 'note') return { ...newRuleForm(''), kind: 'note', text: d.text };
  return {
    kind: 'count',
    subjectType: d.subject.type,
    subjectId: d.subject.id,
    per: d.per,
    min: d.min === undefined ? '' : plain(d.min),
    max: d.max === undefined ? '' : plain(d.max),
    text: d.text,
  };
}

export type RuleFieldKey = 'subject' | 'per' | 'min' | 'max' | 'text';

export interface BuiltRule {
  rule: DraftRule;
  /** Fields whose text is not a whole number. */
  notWhole: RuleFieldKey[];
}

export function buildRule(form: RuleForm, id: string): BuiltRule {
  if (form.kind === 'note') return { rule: { kind: 'note', id, text: form.text }, notWhole: [] };
  const notWhole: RuleFieldKey[] = [];
  const bound = (key: 'min' | 'max'): number | undefined => {
    const v = parseNumber(form[key]);
    if (v === undefined) return undefined;
    if (v === null || !Number.isInteger(v)) {
      notWhole.push(key);
      return undefined;
    }
    return v;
  };
  const min = bound('min');
  const max = bound('max');
  return {
    rule: {
      kind: 'count',
      id,
      subject: { type: form.subjectType, id: form.subjectId },
      per: form.per,
      ...(min === undefined ? {} : { min }),
      ...(max === undefined ? {} : { max }),
      text: form.text,
    },
    notWhole,
  };
}

export function ruleFieldFor(path: string, index: number): RuleFieldKey | null {
  // The list cap (`tooMany`) sits on the list itself; show it on the text field.
  if (path === 'rules') return 'text';
  const m = /^rules\[(\d+)\](?:\.(.+))?$/.exec(path);
  if (m?.[1] === undefined || Number(m[1]) !== index) return null;
  switch (m[2]) {
    case undefined:
      // Whole-rule issues (no bound, minimum above maximum) sit on the first bound.
      return 'min';
    case 'text':
    case 'min':
    case 'max':
    case 'per':
      return m[2];
    case 'subject':
    case 'subject.id':
    case 'subject.type':
      return 'subject';
    default:
      return null;
  }
}
