/**
 * Pure form model of the slot editor (spec 023f). Text fields hold what the person typed (pt-PT
 * decimal comma accepted); `buildSlot` turns the form into a `DraftSlot`, or says which field is
 * not a number. Bounds, quarter steps and clashes stay with the domain (`applyPlanEdit`).
 */
import { MACRO_KEYS, toDraftSlot } from '@prato/domain';
import type { DayType, DraftSlot, MacroKey, Slot, SlotKind } from '@prato/domain';
import { buildDay, emptyDay, parseNumber, toDayForm } from './editor-form';
import type { DayForm } from './editor-form';

export interface ExchangeRow {
  groupId: string;
  /** Portions as typed. */
  portions: string;
}

export interface SlotForm {
  kind: SlotKind;
  rest: boolean;
  training: boolean;
  exchanges: ExchangeRow[];
  targets: DayForm;
  notes: string;
}

/** `kind`, `dayTypes`, `notes`, `exchanges` (the list), `exchanges.0.portions`, `targets.kcal.min`… */
export type SlotFieldKey =
  | 'kind'
  | 'dayTypes'
  | 'notes'
  | 'exchanges'
  | `exchanges.${string}.${'groupId' | 'portions'}`
  | `targets.${MacroKey}.${'min' | 'max'}`;

/** The field key of row `i`. */
export const exchangeKey = (i: number, f: 'groupId' | 'portions'): SlotFieldKey =>
  `exchanges.${String(i)}.${f}`;

const plain = (n: number): string => String(n).replace('.', ',');

/** A new slot: a lunch on both kinds of day, with nothing else filled in. */
export const emptySlotForm = (): SlotForm => ({
  kind: 'lunch',
  rest: true,
  training: true,
  exchanges: [],
  targets: emptyDay(),
  notes: '',
});

export function toSlotForm(slot: Slot): SlotForm {
  const d = toDraftSlot(slot);
  return {
    kind: d.kind,
    rest: d.dayTypes.includes('rest'),
    training: d.dayTypes.includes('training'),
    exchanges: d.exchanges.map((x) => ({ groupId: x.groupId, portions: plain(x.portions) })),
    targets: d.targets ? toDayForm(d.targets) : emptyDay(),
    notes: d.notes ?? '',
  };
}

export interface BuiltSlot {
  slot: DraftSlot;
  /** Fields whose text is not a number. */
  notNumbers: SlotFieldKey[];
}

export function buildSlot(form: SlotForm): BuiltSlot {
  const notNumbers: SlotFieldKey[] = [];
  const dayTypes: DayType[] = [];
  if (form.rest) dayTypes.push('rest');
  if (form.training) dayTypes.push('training');
  const exchanges = form.exchanges.map((x, i) => {
    const portions = parseNumber(x.portions);
    if (portions === null || portions === undefined)
      notNumbers.push(`exchanges.${String(i)}.portions`);
    return { groupId: x.groupId, portions: typeof portions === 'number' ? portions : 0 };
  });
  const targetNots: Extract<SlotFieldKey, `targets.${string}`>[] = [];
  const targets = buildDay(form.targets, 'targets', targetNots);
  notNumbers.push(...targetNots);
  const hasTargets = MACRO_KEYS.some((k) => targets[k] !== undefined);
  return {
    slot: {
      kind: form.kind,
      dayTypes,
      exchanges,
      ...(hasTargets ? { targets } : {}),
      ...(form.notes.trim() === '' ? {} : { notes: form.notes }),
    },
    notNumbers,
  };
}

/** The form field for an issue path of slot `index`; `null` outside the edited slot. */
export function slotFieldFor(index: number): (path: string) => SlotFieldKey | null {
  const base = `slots[${String(index)}]`;
  return (path) => {
    if (path === base || path === `${base}.kind`) return 'kind';
    if (!path.startsWith(`${base}.`)) return null;
    const rest = path.slice(base.length + 1);
    if (rest === 'dayTypes' || rest.startsWith('dayTypes[')) return 'dayTypes';
    if (rest === 'notes') return 'notes';
    if (rest === 'exchanges') return 'exchanges';
    const x = /^exchanges\[(\d+)\]\.(groupId|portions)$/.exec(rest);
    if (x)
      return `exchanges.${x[1] ?? ''}.${x[2] === 'groupId' ? 'groupId' : 'portions'}` as SlotFieldKey;
    const m = /^targets\.(kcal|proteinG|carbsG|fatG|fibreG)(?:\.(min|max))?$/.exec(rest);
    if (m) return `targets.${m[1] as MacroKey}.${m[2] === 'max' ? 'max' : 'min'}`;
    return null;
  };
}

/** The first group not yet in the rows, or `''` when every group is used. */
export function nextGroupId(groupIds: readonly string[], rows: readonly ExchangeRow[]): string {
  return groupIds.find((id) => !rows.some((r) => r.groupId === id)) ?? '';
}
