/**
 * Pure form model for the plan editor (spec 023e): the daily-targets and general forms. Text
 * fields hold what the person typed (pt-PT decimal comma accepted); `build*` turns them into a
 * `PlanEdit` payload, or says which field is not a number. Bounds and cross-field rules stay with
 * the domain (`applyPlanEdit`), never re-implemented here.
 */
import { MACRO_KEYS } from '@prato/domain';
import type { DraftDaily, DraftMacroTargets, DraftTarget, MacroKey } from '@prato/domain';
import { formatNumber } from './format';

export type DayKey = 'rest' | 'training';

export interface MacroField {
  min: string;
  max: string;
  estimated: boolean;
}
export type DayForm = Record<MacroKey, MacroField>;
export interface MetasForm {
  rest: DayForm;
  training: DayForm | null;
}

/** `rest.kcal.min`: a text field of the daily form. */
export type MetasFieldKey = `${DayKey}.${MacroKey}.${'min' | 'max'}`;

const plain = (n: number): string => String(n).replace('.', ',');

export const emptyDay = (): DayForm =>
  Object.fromEntries(MACRO_KEYS.map((k) => [k, { min: '', max: '', estimated: false }])) as DayForm;

export function toDayForm(m: DraftMacroTargets): DayForm {
  const day = emptyDay();
  for (const k of MACRO_KEYS) {
    const t = m[k];
    if (!t) continue;
    day[k] = {
      min: plain(t.min),
      // A point target shows one value: the other field stays empty.
      max: t.max === t.min ? '' : plain(t.max),
      estimated: t.estimated === true,
    };
  }
  return day;
}

export function toMetasForm(daily: DraftDaily): MetasForm {
  return {
    rest: toDayForm(daily.rest),
    training: daily.training ? toDayForm(daily.training) : null,
  };
}

/** A new training block starts as a copy of the rest-day values, so switching it on loses nothing. */
export function withTraining(form: MetasForm, on: boolean): MetasForm {
  if (!on) return { ...form, training: null };
  return { ...form, training: structuredClone(form.rest) };
}

const NUMBER = /^-?\d+(?:[.,]\d+)?$/;

/** `undefined` for an empty field, `null` for text that is not a number. */
export function parseNumber(text: string): number | null | undefined {
  const s = text.trim();
  if (s === '') return undefined;
  if (!NUMBER.test(s)) return null;
  return Number(s.replace(',', '.'));
}

export interface BuiltDaily {
  daily: DraftDaily;
  /** Fields whose text is not a number. */
  notNumbers: MetasFieldKey[];
}

/** `prefix` names the form part in the field keys (`rest`, `training`, `targets`). */
export function buildDay<P extends string>(
  day: DayForm,
  key: P,
  notNumbers: `${P}.${MacroKey}.${'min' | 'max'}`[],
): DraftMacroTargets {
  const out: Partial<Record<MacroKey, DraftTarget>> = {};
  for (const k of MACRO_KEYS) {
    const f = day[k];
    const min = parseNumber(f.min);
    const max = parseNumber(f.max);
    if (min === null) notNumbers.push(`${key}.${k}.min`);
    if (max === null) notNumbers.push(`${key}.${k}.max`);
    const lo = typeof min === 'number' ? min : max;
    if (typeof lo !== 'number') continue;
    const hi = typeof max === 'number' ? max : lo;
    out[k] = f.estimated ? { min: lo, max: hi, estimated: true } : { min: lo, max: hi };
  }
  return out;
}

export function buildDaily(form: MetasForm): BuiltDaily {
  const notNumbers: MetasFieldKey[] = [];
  const rest = buildDay(form.rest, 'rest', notNumbers);
  const training = form.training ? buildDay(form.training, 'training', notNumbers) : undefined;
  return { daily: training ? { rest, training } : { rest }, notNumbers };
}

/** The form field for an issue path under `daily`; `null` when the path is outside the form. */
export function metasFieldFor(path: string): MetasFieldKey | null {
  const m = /^daily\.(rest|training)\.(kcal|proteinG|carbsG|fatG|fibreG)(?:\.(min|max))?$/.exec(
    path,
  );
  if (!m) return null;
  // A whole-target issue (range order, estimate needs a range) sits on the first field.
  return `${m[1] as DayKey}.${m[2] as MacroKey}.${m[3] === 'max' ? 'max' : 'min'}`;
}

export interface GeneralForm {
  /** Percent as typed (0–25). */
  tolerance: string;
  notes: string;
}

export type GeneralFieldKey = 'tolerance' | 'notes';

export function toGeneralForm(content: {
  tolerance?: { pct: number };
  notes?: string;
}): GeneralForm {
  return {
    tolerance: content.tolerance ? plain(Math.round(content.tolerance.pct * 10000) / 100) : '',
    notes: content.notes ?? '',
  };
}

export interface BuiltGeneral {
  tolerancePct: number | null;
  notes: string | null;
  notNumbers: GeneralFieldKey[];
}

export function buildGeneral(form: GeneralForm): BuiltGeneral {
  const pct = parseNumber(form.tolerance);
  return {
    // The domain stores a fraction; the person types a percentage.
    tolerancePct: typeof pct === 'number' ? Math.round(pct * 100) / 10000 : null,
    notes: form.notes.trim() === '' ? null : form.notes,
    notNumbers: pct === null ? ['tolerance'] : [],
  };
}

export function generalFieldFor(path: string): GeneralFieldKey | null {
  if (path === 'tolerance.pct' || path === 'tolerance') return 'tolerance';
  if (path === 'notes') return 'notes';
  return null;
}

/** For display of a tolerance bound in percent. */
export const percentOf = (fraction: number): string => formatNumber(fraction * 100);
