import { FOOD_BOUNDS as B } from './bounds';
import { normaliseName } from './normalise';
import {
  EXCHANGE_CATEGORIES,
  NUTRIENT_KEYS,
  REQUIRED_NUTRIENTS,
  type CatalogEntry,
  type FoodIssue,
  type FoodTable,
  type FoodValidationResult,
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
]);

export function validateCatalog(
  entries: readonly CatalogEntry[],
): FoodValidationResult<CatalogErrorCode, never> {
  const errors: FoodIssue<CatalogErrorCode>[] = [];
  const ids = new Set<string>();
  const owners = new Map<string, number>();
  const categories: readonly string[] = EXCHANGE_CATEGORIES;

  const checkText = (text: string, path: string, entryIndex: number): void => {
    if (text.trim() === '') {
      errors.push({ code: 'blank', path });
      return;
    }
    if (text.length > B.nameMaxLength) errors.push({ code: 'tooLong', path });
    const key = normaliseName(text);
    const owner = owners.get(key);
    if (owner === undefined) owners.set(key, entryIndex);
    else if (owner !== entryIndex) errors.push({ code: 'aliasClash', path });
  };

  entries.forEach((entry, i) => {
    const p = `entries[${String(i)}]`;
    for (const key of Object.keys(entry)) {
      if (!ALLOWED_KEYS.has(key)) errors.push({ code: 'unknownKey', path: `${p}.${key}` });
    }
    if (!B.idPattern.test(entry.id)) errors.push({ code: 'badSlug', path: `${p}.id` });
    else if (ids.has(entry.id)) errors.push({ code: 'duplicateId', path: `${p}.id` });
    ids.add(entry.id);
    checkText(entry.name, `${p}.name`, i);
    entry.aliases.forEach((a, j) => {
      checkText(a, `${p}.aliases[${String(j)}]`, i);
    });
    if (!categories.includes(entry.category)) {
      errors.push({ code: 'unknownCategory', path: `${p}.category` });
    }
    const d = entry.densityGPerMl;
    if (d !== undefined && !(d >= B.densityMin && d <= B.densityMax)) {
      errors.push({ code: 'outOfBounds', path: `${p}.densityGPerMl` });
    }
    if (entry.basis === 'ml' && d === undefined) {
      errors.push({ code: 'missingDensity', path: `${p}.densityGPerMl` });
    }
  });
  return { ok: errors.length === 0, errors, warnings: [] };
}
