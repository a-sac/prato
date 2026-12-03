import { FOOD_BOUNDS as B } from './bounds';
import { isPlainText } from '../text';
import { normaliseName } from './normalise';
import {
  EXCHANGE_CATEGORIES,
  FOOD_SOURCE_IDS,
  NUTRIENT_KEYS,
  REQUIRED_NUTRIENTS,
  type FoodIssue,
  type FoodTable,
  type FoodValidationResult,
  type ImportedSourceTable,
  type NutrientKey,
  type Nutrients,
} from './types';

export const FOOD_ERROR_CODES = [
  'notFinite',
  'outOfBounds',
  'missingRequired',
  'massOver100',
  'partExceedsWhole',
] as const;
export type FoodErrorCode = (typeof FOOD_ERROR_CODES)[number];
export type FoodWarningCode = 'energyMismatch' | 'saltSodiumMismatch';

export const CATALOG_ERROR_CODES = [
  'badSlug',
  'duplicateId',
  'blank',
  'tooLong',
  'aliasClash',
  'unknownCategory',
  'outOfBounds',
  'missingDensity',
  'unknownKey',
  'badType',
  'badText',
  'badRef',
] as const;
export type CatalogErrorCode = (typeof CATALOG_ERROR_CODES)[number];

const maxOf = (k: NutrientKey): number =>
  k === 'energyKcal' ? B.energyKcalMax : k === 'sodiumMg' ? B.sodiumMgMax : B.gramsMax;

const num = (v: number | null | undefined): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const sum = (vals: readonly (number | null)[]): number =>
  vals.reduce<number>((a, v) => a + (v ?? 0), 0);

export function validateNutrients(
  n: Nutrients,
  path: string,
): FoodValidationResult<FoodErrorCode, FoodWarningCode> {
  const errors: FoodIssue<FoodErrorCode>[] = [];
  const warnings: FoodIssue<FoodWarningCode>[] = [];
  const required = new Set<NutrientKey>(REQUIRED_NUTRIENTS);
  for (const k of NUTRIENT_KEYS) {
    const v = n[k] as unknown;
    const p = `${path}.${k}`;
    if (v === null || v === undefined) {
      if (required.has(k)) errors.push({ code: 'missingRequired', path: p });
    } else if (typeof v !== 'number' || !Number.isFinite(v)) {
      errors.push({ code: 'notFinite', path: p });
    } else if (v < 0 || v > maxOf(k)) {
      errors.push({ code: 'outOfBounds', path: p });
    }
  }
  const g = (k: NutrientKey): number | null => num(n[k]);
  const mass = sum([
    g('proteinG'),
    g('carbsG'),
    g('fatG'),
    g('fibreG'),
    g('waterG'),
    g('alcoholG'),
  ]);
  if (mass > B.massMaxG) errors.push({ code: 'massOver100', path });
  const parts: [NutrientKey, NutrientKey][] = [
    ['sugarsG', 'carbsG'],
    ['saturatedFatG', 'fatG'],
  ];
  for (const [part, whole] of parts) {
    const a = g(part);
    const b = g(whole);
    if (a !== null && b !== null && a > b + B.partToleranceG) {
      errors.push({ code: 'partExceedsWhole', path: `${path}.${part}` });
    }
  }
  const e = g('energyKcal');
  const p = g('proteinG');
  const c = g('carbsG');
  const f = g('fatG');
  const fi = g('fibreG');
  if (e !== null && p !== null && c !== null && f !== null && fi !== null) {
    const atwater = 4 * p + 4 * c + 9 * f + 2 * fi + 7 * (g('alcoholG') ?? 0);
    const tol = Math.max(B.atwaterTolerancePct * atwater, B.atwaterToleranceKcal);
    if (Math.abs(e - atwater) > tol) {
      warnings.push({ code: 'energyMismatch', path: `${path}.energyKcal` });
    }
  }
  const salt = g('saltG');
  const sodium = g('sodiumMg');
  if (salt !== null && sodium !== null) {
    const expected = (sodium * 2.5) / 1000;
    const tol = Math.max(B.saltTolerancePct * expected, B.saltToleranceG);
    if (Math.abs(salt - expected) > tol) {
      warnings.push({ code: 'saltSodiumMismatch', path: `${path}.saltG` });
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function validateFoodTable(
  table: FoodTable,
): FoodValidationResult<FoodErrorCode, FoodWarningCode> {
  const errors: FoodIssue<FoodErrorCode>[] = [];
  const warnings: FoodIssue<FoodWarningCode>[] = [];
  table.foods.forEach((food, i) => {
    const r = validateNutrients(food.nutrients, `foods[${String(i)}].nutrients`);
    errors.push(...r.errors);
    warnings.push(...r.warnings);
  });
  return { ok: errors.length === 0, errors, warnings };
}

const ALLOWED_KEYS: ReadonlySet<string> = new Set([
  'id',
  'name',
  'aliases',
  'category',
  'basis',
  'densityGPerMl',
  'refs',
  'refNotes',
]);

export function validateCatalog(
  entries: readonly unknown[],
): FoodValidationResult<CatalogErrorCode, never> {
  const errors: FoodIssue<CatalogErrorCode>[] = [];
  const ids = new Set<string>();
  const owners = new Map<string, number>();
  const categories: readonly string[] = EXCHANGE_CATEGORIES;
  const sources: readonly string[] = FOOD_SOURCE_IDS;

  const checkText = (text: string, path: string, entryIndex: number): void => {
    if (text.trim() === '') {
      errors.push({ code: 'blank', path });
      return;
    }
    if (!isPlainText(text)) {
      errors.push({ code: 'badText', path });
      return;
    }
    if (text.length > B.nameMaxLength) errors.push({ code: 'tooLong', path });
    const key = normaliseName(text);
    const owner = owners.get(key);
    if (owner === undefined) owners.set(key, entryIndex);
    else if (owner !== entryIndex) errors.push({ code: 'aliasClash', path });
  };

  entries.forEach((raw, i) => {
    const p = `entries[${String(i)}]`;
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      errors.push({ code: 'badType', path: p });
      return;
    }
    const entry = raw as Record<string, unknown>;
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_KEYS.has(key)) errors.push({ code: 'unknownKey', path: `${p}.${key}` });
    }
    const { id, name, aliases, category, basis, densityGPerMl: d, refs, refNotes } = entry;
    if (typeof id !== 'string') errors.push({ code: 'badType', path: `${p}.id` });
    else {
      if (!B.idPattern.test(id)) errors.push({ code: 'badSlug', path: `${p}.id` });
      else if (ids.has(id)) errors.push({ code: 'duplicateId', path: `${p}.id` });
      ids.add(id);
    }
    if (typeof name !== 'string') errors.push({ code: 'badType', path: `${p}.name` });
    else checkText(name, `${p}.name`, i);
    if (!Array.isArray(aliases)) errors.push({ code: 'badType', path: `${p}.aliases` });
    else {
      aliases.forEach((a: unknown, j) => {
        const ap = `${p}.aliases[${String(j)}]`;
        if (typeof a !== 'string') errors.push({ code: 'badType', path: ap });
        else checkText(a, ap, i);
      });
    }
    if (typeof category !== 'string' || !categories.includes(category)) {
      errors.push({ code: 'unknownCategory', path: `${p}.category` });
    }
    if (basis !== 'g' && basis !== 'ml') errors.push({ code: 'badType', path: `${p}.basis` });
    if (d !== undefined && !(typeof d === 'number' && d >= B.densityMin && d <= B.densityMax)) {
      errors.push({ code: 'outOfBounds', path: `${p}.densityGPerMl` });
    }
    if (basis === 'ml' && d === undefined) {
      errors.push({ code: 'missingDensity', path: `${p}.densityGPerMl` });
    }
    if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
      errors.push({ code: 'badType', path: `${p}.refs` });
    } else {
      for (const [src, code] of Object.entries(refs)) {
        const rp = `${p}.refs.${src}`;
        if (!sources.includes(src)) errors.push({ code: 'unknownKey', path: rp });
        else if (typeof code !== 'string') errors.push({ code: 'badType', path: rp });
        else if (code.trim() === '') errors.push({ code: 'blank', path: rp });
        else if (!B.codePattern.test(code)) errors.push({ code: 'badRef', path: rp });
      }
    }
    if (refNotes !== undefined) {
      const np = `${p}.refNotes`;
      if (typeof refNotes !== 'object' || refNotes === null || Array.isArray(refNotes)) {
        errors.push({ code: 'badType', path: np });
      } else {
        const have =
          typeof refs === 'object' && refs !== null ? (refs as Record<string, unknown>) : {};
        for (const [src, rn] of Object.entries(refNotes)) {
          const sp = `${np}.${src}`;
          if (!sources.includes(src) || typeof have[src] !== 'string') {
            errors.push({ code: 'unknownKey', path: sp });
            continue;
          }
          if (typeof rn !== 'object' || rn === null || Array.isArray(rn)) {
            errors.push({ code: 'badType', path: sp });
            continue;
          }
          const { match, note, ...extra } = rn as Record<string, unknown>;
          for (const k of Object.keys(extra))
            errors.push({ code: 'unknownKey', path: `${sp}.${k}` });
          if (match !== 'exact' && match !== 'approx') {
            errors.push({ code: 'badType', path: `${sp}.match` });
          }
          if (typeof note !== 'string') errors.push({ code: 'badType', path: `${sp}.note` });
          else if (note.trim() === '') errors.push({ code: 'blank', path: `${sp}.note` });
          else if (!isPlainText(note)) errors.push({ code: 'badText', path: `${sp}.note` });
          else if (note.length > B.refNoteMaxLength)
            errors.push({ code: 'tooLong', path: `${sp}.note` });
        }
      }
    }
  });
  return { ok: errors.length === 0, errors, warnings: [] };
}

export type SourceTableErrorCode =
  | FoodErrorCode
  | 'blank'
  | 'badRef'
  | 'duplicateCode'
  | 'unsorted'
  | 'badText'
  | 'tooLong'
  | 'badCensored';

/** Deterministic order: header fields, then per row (code, name, censored, nutrients). */
export function validateSourceTable(
  t: ImportedSourceTable,
): FoodValidationResult<SourceTableErrorCode, FoodWarningCode> {
  const errors: FoodIssue<SourceTableErrorCode>[] = [];
  const warnings: FoodIssue<FoodWarningCode>[] = [];
  for (const field of ['version', 'licence', 'attribution'] as const) {
    if (t[field].trim() === '') errors.push({ code: 'blank', path: field });
  }
  const seen = new Set<string>();
  let prev: string | undefined;
  t.rows.forEach((row, i) => {
    const p = `rows[${String(i)}]`;
    if (!B.codePattern.test(row.code)) errors.push({ code: 'badRef', path: `${p}.code` });
    if (seen.has(row.code)) errors.push({ code: 'duplicateCode', path: `${p}.code` });
    else if (prev !== undefined && row.code < prev) {
      errors.push({ code: 'unsorted', path: `${p}.code` });
    }
    seen.add(row.code);
    prev = row.code;
    if (!isPlainText(row.name)) errors.push({ code: 'badText', path: `${p}.name` });
    else if (row.name.length > B.sourceNameMaxLength) {
      errors.push({ code: 'tooLong', path: `${p}.name` });
    }
    for (const k of NUTRIENT_KEYS) {
      const c = row.censored?.[k];
      if (c === undefined) continue;
      const bad =
        row.nutrients[k] !== 0 ||
        (c !== 'trace' &&
          !(typeof c.lt === 'number' && Number.isFinite(c.lt) && c.lt > 0 && c.lt <= maxOf(k)));
      if (bad) errors.push({ code: 'badCensored', path: `${p}.censored.${k}` });
    }
    const r = validateNutrients(row.nutrients, `${p}.nutrients`);
    errors.push(...r.errors);
    warnings.push(...r.warnings);
  });
  return { ok: errors.length === 0, errors, warnings };
}
